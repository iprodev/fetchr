// notifycenter's client api, with the app's public key. requests that send
// json go as text/plain (notifycenter takes any content type), so browsers
// don't need to ask first (no cors preflight) and they can go out while a
// page closes.

import type { NcConfig } from "$lib/notifycenter/config";

export type NcContext = {
    user: string;
    platform: "web";
    locale: string;
    version: string;
    tags: string[];
};

export type NcEventType = "seen" | "read" | "click" | "dismiss" | "unread";

export type NcCollectEvent =
    | { type: "pageview"; path: string; referrer?: string }
    | { type: "event"; name: string; path?: string; props?: Record<string, string | number | boolean>; value?: number };

export type NcPushConfig = {
    webPush: { enabled: boolean; publicKey: string };
};

// a browser's push subscription as notifycenter takes it: the endpoint and
// its keys, nothing else
export type NcWebPushSubscription = {
    endpoint: string;
    keys: { p256dh: string; auth: string };
};

export class NcError extends Error {
    // retryAfter: seconds from the Retry-After header, 0 without one
    constructor(public status: number, public code: string, message: string, public retryAfter = 0) {
        super(message);
    }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// a registration refused for its address (429) is tried again this often
const REGISTRATION_RETRIES = 3;

export class NcApi {
    constructor(
        readonly config: NcConfig,
        private fetchFn: typeof fetch = (...a) => fetch(...a),
        private wait: (ms: number) => Promise<void> = sleep,
    ) {}

    url(path: string, query: Record<string, string> = {}) {
        const params = new URLSearchParams({ key: this.config.key, ...query });
        return `${this.config.server}${path}?${params}`;
    }

    private async send(path: string, body: unknown, keepalive = false) {
        const response = await this.fetchFn(this.url(path), {
            method: "POST",
            credentials: "omit",
            keepalive,
            headers: { "Content-Type": "text/plain;charset=UTF-8" },
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            throw await NcApi.error(response);
        }

        return response.status === 204 ? null : response.json().catch(() => null);
    }

    static async error(response: Response) {
        const body = await response.json().catch(() => null);
        const error = body?.error ?? {};
        return new NcError(
            response.status,
            typeof error.code === "string" ? error.code : "http_" + response.status,
            typeof error.message === "string" ? error.message : response.statusText,
            Number(response.headers.get("Retry-After")) || 0,
        );
    }

    static query(context: NcContext): Record<string, string> {
        const query: Record<string, string> = {
            user: context.user,
            platform: context.platform,
            locale: context.locale,
        };
        if (context.version) query.version = context.version;
        if (context.tags.length) query.tags = context.tags.join(",");
        return query;
    }

    // the live notifications for this device: the answer, or null when
    // nothing changed since the answer with etag
    async inbox(context: NcContext, etag?: string): Promise<{ body: unknown, etag: string } | null> {
        const response = await this.fetchFn(this.url("/v1/inbox", NcApi.query(context)), {
            credentials: "omit",
            cache: "no-store",
            headers: etag ? { "If-None-Match": etag } : {},
        });

        if (response.status === 304) return null;
        if (!response.ok) throw await NcApi.error(response);

        return {
            body: await response.json(),
            etag: response.headers.get("ETag") ?? "",
        };
    }

    events(user: string, events: { id: string, type: NcEventType }[]) {
        return this.send("/v1/inbox/events", { user, events }, true);
    }

    streamURL(user: string) {
        return this.url("/v1/stream", { user });
    }

    async pushConfig(): Promise<NcPushConfig> {
        const response = await this.fetchFn(this.url("/v1/push/config"), { credentials: "omit" });
        if (!response.ok) throw await NcApi.error(response);

        const body = await response.json();
        return {
            webPush: {
                enabled: body?.webPush?.enabled === true,
                publicKey: typeof body?.webPush?.publicKey === "string" ? body.webPush.publicKey : "",
            },
        };
    }

    // notifycenter limits registrations per address, and many devices can
    // share one (a class on one wi-fi, a mobile carrier's shared address). so
    // a 429 is tried again after Retry-After, and a few random seconds more to
    // spread them out, up to three times, like notifycenter's own sdk
    async subscribe(context: NcContext, subscription: NcWebPushSubscription) {
        const body = {
            user: context.user,
            type: "webpush",
            subscription,
            platform: context.platform,
            locale: context.locale,
            version: context.version,
            tags: context.tags,
        };

        for (let tries = 0; ; tries++) {
            try {
                return await this.send("/v1/push/subscriptions", body);
            } catch (e) {
                if (!(e instanceof NcError) || e.status !== 429 || tries >= REGISTRATION_RETRIES) throw e;
                const seconds = Math.min(60, Math.max(1, e.retryAfter || 5));
                await this.wait(seconds * 1000 + Math.random() * 3000);
            }
        }
    }

    unsubscribe(endpoint: string) {
        return this.send("/v1/push/unsubscribe", { type: "webpush", endpoint });
    }

    collect(events: NcCollectEvent[], who: { user?: string, anonymous?: boolean }, keepalive = false) {
        const body: Record<string, unknown> = { events };
        if (who.user) body.user = who.user;
        if (who.anonymous) body.anonymous = true;
        return this.send("/v1/collect", body, keepalive);
    }
}

// only the parts notifycenter takes: the endpoint and the two keys
export const subscriptionBody = (subscription: PushSubscription | PushSubscriptionJSON): NcWebPushSubscription | null => {
    const json = "toJSON" in subscription && typeof subscription.toJSON === "function"
        ? subscription.toJSON()
        : subscription as PushSubscriptionJSON;

    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;
    if (!json.endpoint || !p256dh || !auth) return null;

    return { endpoint: json.endpoint, keys: { p256dh, auth } };
};
