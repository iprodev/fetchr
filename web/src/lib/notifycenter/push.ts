// web push from notifycenter: notifications while fetchr is closed.
// browsers only ask for permission after a tap, so turning push on always
// starts from a button (the first-run card or the switch in settings).
// on iphone and ipad it only works in fetchr added to the home screen
// (ios 16.4+), so safari itself gets a hint on how to do that instead.

import { get, writable } from "svelte/store";
import { dev } from "$app/environment";

import { subscriptionBody } from "$lib/notifycenter/api";
import { currentDeviceInfo, systemOf } from "$lib/notifycenter/device";
import { ncApi, ncContext, remember } from "$lib/notifycenter/state";

export type PushState =
    // not checked yet
    | "unknown"
    // this browser can't get push notifications
    | "unsupported"
    // iphone or ipad in safari: only fetchr on the home screen can
    | "ios-browser"
    // the browser blocks notifications from fetchr
    | "denied"
    // notifycenter has no web push for this app
    | "unavailable"
    | "off"
    | "on";

export const pushState = writable<PushState>("unknown");
export const pushBusy = writable(false);

const WORKER = "/service-worker.js";
const SYNC_KEY = "push-sync";

// the app's web push key from notifycenter, or null when it has no web push.
// asked once per page (again after an error)
let serverKey: Promise<string | null> | null = null;

const webPushKey = () => {
    const api = get(ncApi);
    if (!api) return Promise.resolve(null);

    serverKey ??= api.pushConfig()
        .then(config => config.webPush.enabled && config.webPush.publicKey || null)
        .catch(() => {
            serverKey = null;
            return null;
        });

    return serverKey;
};

const supported = () =>
    typeof window !== "undefined"
    && window.isSecureContext
    && "serviceWorker" in navigator
    && "PushManager" in window
    && "Notification" in window;

const isIOSBrowser = () => {
    const info = currentDeviceInfo();
    return systemOf(info) === "ios" && !info.standalone;
};

// the worker is registered only when someone turns push on
const register = async () => {
    const reg = await navigator.serviceWorker.register(WORKER, {
        scope: "/",
        type: dev ? "module" : "classic",
    });
    await navigator.serviceWorker.ready;
    return reg;
};

const registration = () => navigator.serviceWorker.getRegistration("/");

const keyBytes = (base64url: string) => {
    const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
};

const sameKey = (a: ArrayBuffer | null | undefined, b: Uint8Array) => {
    if (!a) return false;
    const bytes = new Uint8Array(a);
    return bytes.length === b.length && bytes.every((v, i) => v === b[i]);
};

// what notifycenter was last told about this subscription
const fingerprint = (endpoint: string) => {
    const context = get(ncContext);
    if (!context) return "";
    return JSON.stringify([endpoint, context.user, context.locale, context.version, context.tags]);
};

const tellNotifyCenter = async (subscription: PushSubscription) => {
    const api = get(ncApi);
    const context = get(ncContext);
    const body = subscriptionBody(subscription);
    if (!api || !context || !body) return;

    await api.subscribe(context, body);
    remember.set(SYNC_KEY, fingerprint(body.endpoint));
};

export const checkPush = async (): Promise<PushState> => {
    let state: PushState;

    if (!get(ncApi) || !await webPushKey()) {
        state = "unavailable";
    } else if (isIOSBrowser()) {
        state = "ios-browser";
    } else if (!supported()) {
        state = "unsupported";
    } else if (Notification.permission === "denied") {
        state = "denied";
    } else {
        const reg = await registration().catch(() => undefined);
        const subscription = await reg?.pushManager.getSubscription().catch(() => null);
        state = subscription && Notification.permission === "granted" ? "on" : "off";
    }

    pushState.set(state);
    return state;
};

// call from a click
export const enablePush = async (): Promise<PushState> => {
    const api = get(ncApi);
    if (!api || !supported() || isIOSBrowser()) return checkPush();

    pushBusy.set(true);
    try {
        // asked first, while the tap still counts
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
            pushState.set(permission === "denied" ? "denied" : "off");
            return get(pushState);
        }

        const [publicKey, reg] = await Promise.all([webPushKey(), register()]);
        if (!publicKey) {
            pushState.set("unavailable");
            return "unavailable";
        }

        const key = keyBytes(publicKey);
        let subscription = await reg.pushManager.getSubscription();

        // made for another server key: start over
        if (subscription && !sameKey(subscription.options?.applicationServerKey, key)) {
            await subscription.unsubscribe().catch(() => {});
            subscription = null;
        }

        subscription ??= await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: key,
        });

        await tellNotifyCenter(subscription);
        pushState.set("on");
        return "on";
    } catch (e) {
        console.error("notifycenter: couldn't turn on notifications", e);
        return checkPush();
    } finally {
        pushBusy.set(false);
    }
};

export const disablePush = async (): Promise<PushState> => {
    pushBusy.set(true);
    try {
        const reg = await registration();
        const subscription = await reg?.pushManager.getSubscription();

        if (subscription) {
            // notifycenter first, then the browser
            await get(ncApi)?.unsubscribe(subscription.endpoint).catch(() => {});
            await subscription.unsubscribe().catch(() => {});
        }

        remember.remove(SYNC_KEY);
        pushState.set("off");
        return "off";
    } finally {
        pushBusy.set(false);
    }
};

// keeps notifycenter's copy of the subscription in step with the language,
// version and device id, and with a new endpoint from the browser
export const syncPush = async () => {
    if (!get(ncApi) || !supported() || Notification.permission !== "granted") return;

    const reg = await registration().catch(() => undefined);
    const subscription = await reg?.pushManager.getSubscription().catch(() => null);
    if (!subscription) return;

    if (remember.get(SYNC_KEY) !== fingerprint(subscription.endpoint)) {
        await tellNotifyCenter(subscription).catch(() => {});
    }
};
