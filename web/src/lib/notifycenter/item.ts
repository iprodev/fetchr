// an announcement from notifycenter's inbox answer, checked and cleaned.
// fetchr shows toasts, banners and dialogs ("modal" in notifycenter); it has
// no bell or inbox list, so notifications that are only for the inbox aren't
// shown.

import { safeUrl, sanitizeHtml } from "$lib/notifycenter/sanitize";

export const displays = ["inbox", "toast", "banner", "modal"] as const;
export const levels = ["info", "success", "warning", "error"] as const;
export const sizes = ["small", "medium", "large"] as const;

export const toastPositions = [
    "top-start", "top-center", "top-end",
    "bottom-start", "bottom-center", "bottom-end",
] as const;
export const bannerPositions = ["top", "bottom"] as const;
export const modalPositions = ["center", "top", "bottom"] as const;

export type Display = typeof displays[number];
export type Level = typeof levels[number];
export type Size = typeof sizes[number];
export type ToastPosition = typeof toastPositions[number];
export type BannerPosition = typeof bannerPositions[number];
export type ModalPosition = typeof modalPositions[number];

export type NcAppearance = {
    position: ToastPosition | BannerPosition | ModalPosition;
    size: Size;
    // seconds it stays, 0 = until it's closed
    duration: number;
    // seconds to wait before it's shown
    delay: number;
};

export type NcAction = {
    id: string;
    label: string;
    // an http(s) link, or null when it has none (or one that isn't opened)
    url: string | null;
};

export type NcState = {
    seen: boolean;
    read: boolean;
    clicked: boolean;
    dismissed: boolean;
};

export type NcItem = {
    id: string;
    display: Display;
    level: Level;
    title: string;
    // cleaned html of the text, empty when there's only plain text
    html: string;
    text: string;
    dir: "ltr" | "rtl";
    lang: string;
    image: string | null;
    url: string | null;
    actions: NcAction[];
    dismissible: boolean;
    priority: number;
    appearance: NcAppearance;
    state: NcState;
};

export type NcInbox = {
    items: NcItem[];
    // seconds until the inbox is asked again
    pollAfter: number;
    // whether the app counts visits (statistics are on in notifycenter)
    analytics: boolean;
};

// a toast stays this long unless the notification says otherwise
export const TOAST_DURATION = 6;
export const MAX_SECONDS = 3600;

const rtlLanguages = ["fa", "ar", "ckb", "he", "ur", "ps", "sd", "ug", "yi", "dv"];

export const directionOf = (locale: string): "ltr" | "rtl" => {
    const [language, ...rest] = locale.toLowerCase().split(/[-_]/);
    // kurdish and others in arabic script ("ku-Arab")
    if (rest.includes("arab")) return "rtl";
    return rtlLanguages.includes(language) ? "rtl" : "ltr";
};

const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === "object" && !Array.isArray(value);

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(value as T) ? value as T : fallback;

const text = (value: unknown, max: number) =>
    typeof value === "string" ? value.slice(0, max) : "";

const seconds = (value: unknown, fallback: number) => {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.min(MAX_SECONDS, Math.max(0, Math.round(value)));
};

export const parseAppearance = (display: Display, value: unknown): NcAppearance => {
    const raw = isObject(value) ? value : {};

    const position =
        display === "toast"
            ? oneOf(raw.position, toastPositions, "top-end")
        : display === "banner"
            ? oneOf(raw.position, bannerPositions, "top")
            : oneOf(raw.position, modalPositions, "center");

    return {
        position,
        size: oneOf(raw.size, sizes, "medium"),
        // toasts close by themselves after a while, banners and dialogs
        // stay until they're closed unless they have a duration
        duration: seconds(raw.duration, display === "toast" ? TOAST_DURATION : 0),
        delay: seconds(raw.delay, 0),
    };
};

const parseState = (value: unknown): NcState => {
    const raw = isObject(value) ? value : {};
    return {
        seen: raw.seen === true,
        read: raw.read === true,
        clicked: raw.clicked === true,
        dismissed: raw.dismissed === true,
    };
};

export const parseItem = (value: unknown, base: string): NcItem | null => {
    if (!isObject(value)) return null;

    const id = value.id;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        return null;
    }

    const display = oneOf(value.display, displays, "inbox");
    if (value.display !== display) return null;

    const title = text(value.title, 200).trim();
    if (!title) return null;

    const lang = text(value.locale, 35);

    const actions = (Array.isArray(value.actions) ? value.actions : [])
        .filter(isObject)
        .map((action, i): NcAction | null => {
            const label = text(action.label, 80).trim();
            if (!label) return null;

            return {
                id: text(action.id, 64) || `action-${i + 1}`,
                label,
                url: safeUrl(action.url, base),
            };
        })
        .filter((action): action is NcAction => !!action)
        .slice(0, 3);

    return {
        id,
        display,
        level: oneOf(value.level, levels, "info"),
        title,
        html: sanitizeHtml(text(value.html, 20000), base),
        text: text(value.text, 5000),
        dir: value.dir === "rtl" || value.dir === "ltr"
            ? value.dir
            : directionOf(lang),
        lang,
        image: safeUrl(value.imageUrl, base),
        url: safeUrl(value.url, base),
        actions,
        dismissible: value.dismissible !== false,
        priority: typeof value.priority === "number" ? value.priority : 0,
        appearance: parseAppearance(display, value.appearance),
        state: parseState(value.state),
    };
};

export const parseInbox = (value: unknown, base: string): NcInbox => {
    const raw = isObject(value) ? value : {};
    const items = (Array.isArray(raw.items) ? raw.items : [])
        .map(item => parseItem(item, base))
        .filter((item): item is NcItem => !!item);

    const pollAfter = typeof raw.pollAfter === "number" && Number.isFinite(raw.pollAfter)
        ? Math.min(MAX_SECONDS, Math.max(15, Math.round(raw.pollAfter)))
        : 60;

    return {
        items,
        pollAfter,
        analytics: raw.analytics === true,
    };
};

// a banner or dialog with a duration is shown once, like a toast
export const showsOnce = (item: NcItem) =>
    item.display === "toast" || item.appearance.duration > 0;

// whether fetchr shows the notification now, by notifycenter's rules for
// each display type
export const wantsShowing = (item: NcItem): boolean => {
    if (item.state.dismissed) return false;
    if (showsOnce(item) && item.state.seen) return false;

    switch (item.display) {
        case "toast":
        case "banner":
            return true;
        case "modal":
            // a dialog that can be closed is done once its link was opened;
            // one that can't stays until it ends
            return !(item.dismissible && item.state.clicked);
        default:
            return false;
    }
};
