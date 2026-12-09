/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

// fetchr's service worker is only for push notifications from notifycenter:
// it shows them and reports when one is opened. it has no fetch handler, so
// it caches nothing and the site loads and updates as it always did.
// it's registered only when notifycenter is set up (see $lib/notifycenter).

import { loadConfig } from "$lib/notifycenter/config";
import { clickTarget, notificationOptions, parsePush, type NcPush } from "$lib/notifycenter/push-payload";

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener("install", () => {
    sw.skipWaiting();
});

sw.addEventListener("activate", (event) => {
    event.waitUntil(sw.clients.claim());
});

// waitUntil throws for events the browser didn't send itself (tests send
// some): the work still runs then
const keepAlive = (event: ExtendableEvent, work: Promise<unknown>) => {
    try {
        event.waitUntil(work);
    } catch {
        // not dispatched by the browser
    }
};

const reportOpen = async (push: NcPush) => {
    if (!push.delivery) return;

    const config = await loadConfig();
    if (!config) return;

    // counts the open in the delivery report and a click of the user
    await fetch(`${config.server}/v1/push/opened`, {
        method: "POST",
        credentials: "omit",
        keepalive: true,
        headers: { "Content-Type": "text/plain;charset=UTF-8" },
        body: JSON.stringify({ delivery: push.delivery }),
    }).catch(() => {});
};

const focusOrOpen = async (url: string) => {
    const windows = await sw.clients.matchAll({ type: "window", includeUncontrolled: true });

    for (const client of windows) {
        if (client.url === url && "focus" in client) {
            return client.focus();
        }
    }

    // a page of fetchr that's already open goes to the link
    const own = new URL(url).origin === sw.location.origin;
    const open = windows.find(client => "navigate" in client);
    if (own && open) {
        return open.navigate(url).then(client => client?.focus());
    }

    return sw.clients.openWindow(url);
};

sw.addEventListener("push", (event) => {
    let data: unknown = null;
    try {
        data = event.data?.json();
    } catch {
        return;
    }

    const push = parsePush(data, sw.location.origin);
    if (!push) return;

    keepAlive(event, sw.registration.showNotification(push.title, notificationOptions(push)));
});

sw.addEventListener("notificationclick", (event) => {
    const push = parsePush({ ...event.notification.data, nc: 1 }, sw.location.origin);
    if (!push) return;

    event.notification.close();

    const target = clickTarget(push, event.action, sw.location.origin);
    keepAlive(event, Promise.all([
        reportOpen(push),
        focusOrOpen(target).catch(() => {}),
    ]));
});
