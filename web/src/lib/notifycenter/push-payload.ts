// a web push message from notifycenter, as the service worker gets it:
// { nc: 1, id, title, body, level, display, dir, lang, url, image, actions,
//   track, delivery, … }. used by the service worker, kept here so it can be
// tested.

import { safeUrl } from "$lib/notifycenter/sanitize";

export type NcPush = {
    id: string;
    title: string;
    body: string;
    level: string;
    display: string;
    dir: "ltr" | "rtl" | "auto";
    lang: string;
    url: string | null;
    image: string | null;
    actions: { label: string, url: string | null }[];
    // signed token for /v1/push/opened
    delivery: string;
};

const str = (value: unknown, max = 5000) =>
    typeof value === "string" ? value.slice(0, max) : "";

export const parsePush = (data: unknown, origin: string): NcPush | null => {
    if (!data || typeof data !== "object") return null;

    const raw = data as Record<string, unknown>;
    // pushes that aren't from notifycenter aren't for this code
    if (raw.nc !== 1) return null;

    const id = str(raw.id, 64);
    const title = str(raw.title, 200) || str(raw.appName, 200);
    if (!id || !title) return null;

    const actions = (Array.isArray(raw.actions) ? raw.actions : [])
        .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
        .map(a => ({ label: str(a.label, 80), url: safeUrl(a.url, origin) }))
        .filter(a => a.label)
        .slice(0, 3);

    return {
        id,
        title,
        body: str(raw.body),
        level: str(raw.level, 16),
        display: str(raw.display, 16),
        dir: raw.dir === "rtl" || raw.dir === "ltr" ? raw.dir : "auto",
        lang: str(raw.lang, 35),
        url: safeUrl(raw.url, origin),
        image: safeUrl(raw.image, origin),
        actions,
        delivery: str(raw.delivery, 2048),
    };
};

export const ICON = "/icons/android-chrome-192x192.png";
export const BADGE = "/icons/maskable/96.png";

type ShowOptions = NotificationOptions & {
    image?: string;
    actions?: { action: string, title: string }[];
    timestamp?: number;
};

export const notificationOptions = (push: NcPush): ShowOptions => {
    const options: ShowOptions = {
        body: push.body,
        dir: push.dir,
        lang: push.lang,
        tag: "nc-" + push.id,
        icon: ICON,
        badge: BADGE,
        data: push,
        // a dialog or an error stays until it's handled
        requireInteraction: push.display === "modal" || push.level === "error",
        timestamp: Date.now(),
    };

    if (push.image) options.image = push.image;
    if (push.actions.length) {
        options.actions = push.actions.map((a, i) => ({ action: "nc-" + i, title: a.label }));
    }

    return options;
};

// where a click goes: the button's link, the notification's link, or fetchr
export const clickTarget = (push: NcPush, action: string, origin: string): string => {
    const button = /^nc-(\d)$/.exec(action ?? "");
    if (button) {
        const url = push.actions[Number(button[1])]?.url;
        if (url) return url;
    }

    return push.url ?? new URL("/", origin).href;
};
