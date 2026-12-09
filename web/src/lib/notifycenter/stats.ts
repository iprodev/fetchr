// visit statistics in notifycenter. page views are fetchr's own route names
// ("/settings/appearance"), with only the origin of the referrer and no
// device id. events ("language" { lang: "fa" }) go with the device id, which
// notifycenter only uses to credit them to a notification that was clicked
// shortly before. a visitor who agreed to be remembered (privacy settings,
// or the banner at the bottom) is counted by that random id across visits,
// so segments and automations can find them.
// nothing is sent with do not track or gpc on, or with statistics off.

import { get } from "svelte/store";

import settings from "$lib/state/settings";
import { eventName, referrerOrigin } from "$lib/notifycenter/stats-utils";
import { ncApi, ncConfig, ncContext, ncLoaded, ncStatistics } from "$lib/notifycenter/state";

import type { NcCollectEvent } from "$lib/notifycenter/api";

type Pending = { event: NcCollectEvent, withUser: boolean };

let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let firstPage = true;

const send = (keepalive = false) => {
    clearTimeout(timer);
    timer = undefined;

    const api = get(ncApi);
    const context = get(ncContext);
    // until the inbox answered it's unknown whether the app counts visits,
    // so what was recorded waits
    if (!api || !context || !pending.length || !get(ncLoaded)) return;

    const batch = pending;
    pending = [];
    if (!get(ncStatistics)) return;

    const remembered = get(settings).privacy.rememberDevice;
    const who = { user: context.user, anonymous: true };

    if (remembered) {
        for (let i = 0; i < batch.length; i += 50) {
            api.collect(batch.slice(i, i + 50).map(p => p.event), who, keepalive).catch(() => {});
        }
        return;
    }

    // without consent, page views go without the id
    const views = batch.filter(p => !p.withUser).map(p => p.event);
    const events = batch.filter(p => p.withUser).map(p => p.event);

    for (let i = 0; i < views.length; i += 50) {
        api.collect(views.slice(i, i + 50), {}, keepalive).catch(() => {});
    }
    for (let i = 0; i < events.length; i += 50) {
        api.collect(events.slice(i, i + 50), { user: context.user }, keepalive).catch(() => {});
    }
};

const add = (item: Pending) => {
    // off for good on this page: don't keep anything
    if (get(ncConfig) === null || (get(ncLoaded) && !get(ncStatistics))) return;

    if (pending.length >= 200) pending.shift();
    pending.push(item);
    timer ??= setTimeout(send, 1500);
};

let lastPath = "";

// a page view: path is the route's name in fetchr (see pagePath). the same
// page again right after (fetchr tidying its address, a new #section) isn't
// another view
export const pageview = (path: string) => {
    if (path === lastPath) return;
    lastPath = path;

    const event: NcCollectEvent = { type: "pageview", path };

    if (firstPage) {
        firstPage = false;
        const referrer = referrerOrigin(document.referrer, location.origin);
        if (referrer) event.referrer = referrer;
    }

    add({ event, withUser: false });
};

export const track = (name: string, props?: Record<string, string | number | boolean>, value?: number) => {
    const clean = eventName(name);
    if (!clean) return;

    const event: NcCollectEvent = { type: "event", name: clean };
    if (props) event.props = props;
    if (typeof value === "number" && Number.isFinite(value)) event.value = value;

    add({ event, withUser: true });
};

export const flushStats = () => send(true);

// notifycenter is off on this instance: nothing waits for it
ncConfig.subscribe(config => {
    if (config === null) {
        clearTimeout(timer);
        timer = undefined;
        pending = [];
    }
});

// once the inbox answered, what waited is sent (or dropped)
ncLoaded.subscribe(loaded => {
    if (loaded && pending.length) {
        clearTimeout(timer);
        timer = setTimeout(send, 300);
    }
});
