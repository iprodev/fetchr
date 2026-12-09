// fetchr's side of notifycenter: asks for the announcements of this device,
// shows the toasts, banners and dialogs among them in fetchr's own design,
// and tells notifycenter what was seen, opened and closed. a live stream
// (/v1/stream) says when something changed, but only while the page is
// visible; a hidden page asks nothing.

import { get, writable, type Readable } from "svelte/store";
import { goto } from "$app/navigation";

import { loadConfig } from "$lib/notifycenter/config";
import { NcApi, type NcContext, type NcEventType } from "$lib/notifycenter/api";
import { parseInbox, wantsShowing, type NcItem } from "$lib/notifycenter/item";
import { currentDeviceInfo, deviceId, deviceTags } from "$lib/notifycenter/device";
import { ncApi, ncConfig, ncContext, ncLoaded, ncServerAnalytics } from "$lib/notifycenter/state";

// what's on screen now, sorted by priority
export const ncShown = writable<NcItem[]>([]);

let api: NcApi | null = null;
let etag = "";
let pollAfter = 60;
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let stream: EventSource | null = null;
let fetching: Promise<void> | null = null;
let fetchAgain = false;
let started = false;

// ids handled on this page: shown, waiting for their delay, or closed
const handled = new Set<string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

// --- reporting what the user did

const queue: { id: string, type: NcEventType }[] = [];
let queueTimer: ReturnType<typeof setTimeout> | undefined;

const flushEvents = () => {
    clearTimeout(queueTimer);
    queueTimer = undefined;

    const context = get(ncContext);
    if (!api || !context || !queue.length) return;

    const events = queue.splice(0, 100);
    api.events(context.user, events).catch(() => {});
};

export const report = (item: NcItem, type: NcEventType) => {
    queue.push({ id: item.id, type });
    queueTimer ??= setTimeout(flushEvents, 300);
};

// --- showing

const sortShown = (items: NcItem[]) =>
    [...items].sort((a, b) => b.priority - a.priority);

const hide = (id: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    ncShown.update(items => items.filter(item => item.id !== id));
};

const show = (item: NcItem) => {
    timers.delete(item.id);
    ncShown.update(items => sortShown([...items.filter(i => i.id !== item.id), item]));
    report(item, "seen");

    // closing by time isn't a dismissal
    if (item.appearance.duration > 0) {
        timers.set(item.id, setTimeout(() => hide(item.id), item.appearance.duration * 1000));
    }
};

const apply = (items: NcItem[]) => {
    const live = new Map(items.map(item => [item.id, item]));

    // gone (ended, archived) or closed on another device
    for (const shown of get(ncShown)) {
        const now = live.get(shown.id);
        if (!now || now.state.dismissed) {
            hide(shown.id);
        }
    }

    // changed since it was shown (a fixed typo, another language)
    ncShown.update(shown => shown.map(item => {
        const now = live.get(item.id);
        return now ? { ...now, state: item.state } : item;
    }));

    for (const item of items) {
        if (handled.has(item.id) || !wantsShowing(item)) continue;
        handled.add(item.id);

        if (item.appearance.delay > 0) {
            timers.set(item.id, setTimeout(() => show(item), item.appearance.delay * 1000));
        } else {
            show(item);
        }
    }
};

// --- what the user does with them

const openLink = (url: string) => {
    const target = new URL(url);

    if (target.origin === location.origin) {
        return goto(target.pathname + target.search + target.hash);
    }

    window.open(target.href, "_blank", "noopener,noreferrer");
};

// the notification itself was clicked
export const openItem = (item: NcItem) => {
    if (!item.url) return;

    report(item, "click");
    openLink(item.url);

    // a banner stays until it's closed, and so does a dialog that can't be
    if (item.display === "toast" || (item.display === "modal" && item.dismissible)) {
        hide(item.id);
    }
};

export const runAction = (item: NcItem, index: number) => {
    const action = item.actions[index];
    if (!action) return;

    report(item, "click");
    if (action.url) openLink(action.url);

    if (item.display !== "banner" && (item.display === "toast" || item.dismissible)) {
        hide(item.id);
    }
};

export const dismissItem = (item: NcItem) => {
    if (!item.dismissible) return;

    report(item, "dismiss");
    hide(item.id);
};

// --- asking notifycenter

const schedule = () => {
    clearTimeout(pollTimer);
    if (document.visibilityState !== "visible") return;

    // with a live stream, asking now and then is only a safety net
    const open = stream?.readyState === EventSource.OPEN;
    const seconds = open ? Math.max(300, pollAfter) : pollAfter;
    pollTimer = setTimeout(refresh, seconds * 1000);
};

export const refresh = (): Promise<void> => {
    if (fetching) {
        fetchAgain = true;
        return fetching;
    }

    const context = get(ncContext);
    if (!api || !context) return Promise.resolve();

    fetching = api.inbox(context, etag)
        .then(answer => {
            if (!answer) return;

            const inbox = parseInbox(answer.body, location.origin);
            etag = answer.etag;
            pollAfter = inbox.pollAfter;
            ncServerAnalytics.set(inbox.analytics);
            ncLoaded.set(true);
            apply(inbox.items);
        })
        .catch(() => {
            // offline or notifycenter is down: it's asked again later
        })
        .finally(() => {
            fetching = null;
            if (fetchAgain) {
                fetchAgain = false;
                refresh();
            } else {
                schedule();
            }
        });

    return fetching;
};

const openStream = () => {
    const context = get(ncContext);
    if (!api || !context || stream || typeof EventSource === "undefined") return;

    stream = new EventSource(api.streamURL(context.user));

    stream.addEventListener("ready", (e) => {
        try {
            const data = JSON.parse((e as MessageEvent).data);
            if (typeof data?.pollAfter === "number") pollAfter = Math.max(15, data.pollAfter);
        } catch {
            // keep the old interval
        }
        schedule();
    });

    // something was published or changed, or this user did something on
    // another device: ask again
    stream.addEventListener("changed", () => refresh());
    stream.addEventListener("state", () => refresh());

    stream.addEventListener("error", () => {
        // the browser reconnects by itself unless the server said no
        if (stream?.readyState === EventSource.CLOSED) {
            closeStream();
            schedule();
        }
    });
};

const closeStream = () => {
    stream?.close();
    stream = null;
};

const onVisibility = () => {
    if (document.visibilityState === "visible") {
        refresh();
        openStream();
    } else {
        closeStream();
        clearTimeout(pollTimer);
        flushEvents();
    }
};

const appVersion = async () => {
    try {
        const response = await fetch("/version.json", { cache: "no-cache" });
        const body = await response.json();
        return typeof body?.version === "string" ? body.version : "";
    } catch {
        return "";
    }
};

export const startNotifyCenter = async (locale: Readable<string>) => {
    if (started) return;
    started = true;

    const config = await loadConfig();
    ncConfig.set(config);
    if (!config) return;

    api = new NcApi(config);

    const version = await appVersion();
    const context = (lang: string): NcContext => ({
        user: deviceId(),
        platform: "web",
        locale: lang,
        version,
        tags: deviceTags(currentDeviceInfo()),
    });

    ncContext.set(context(get(locale)));
    ncApi.set(api);

    // another language has other translations
    locale.subscribe(lang => {
        const current = get(ncContext);
        if (!current || current.locale === lang) return;

        ncContext.set({ ...current, locale: lang });
        etag = "";
        refresh();
    });

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flushEvents);

    if (document.visibilityState === "visible") {
        await refresh();
        openStream();
    }
};

// a new device id (consent was taken back): asked again as that device
export const setUser = (user: string) => {
    const current = get(ncContext);
    if (!current || current.user === user) return;

    flushEvents();
    closeStream();
    ncContext.set({ ...current, user });
    etag = "";

    if (document.visibilityState === "visible") {
        refresh();
        openStream();
    }
};
