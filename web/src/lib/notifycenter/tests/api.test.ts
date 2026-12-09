import { describe, expect, it } from "vitest";
import { NcApi, NcError, type NcContext } from "$lib/notifycenter/api";

const config = { server: "https://nc.example.com", key: "pk_ExampleExampleExample1" };

const context: NcContext = {
    user: "anon-0123456789abcdef0123456789abcdef",
    platform: "web",
    locale: "fa",
    version: "1.4.0",
    tags: ["android", "installed"],
};

type Call = { url: URL, init: RequestInit };

const fake = (respond: (call: Call) => Response) => {
    const calls: Call[] = [];
    const fn = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const call = { url: new URL(String(input)), init };
        calls.push(call);
        return respond(call);
    }) as typeof fetch;
    return { calls, api: new NcApi(config, fn) };
};

const json = (body: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" }, ...init });

describe("NcApi", () => {
    it("asks for the inbox with the device's details", async () => {
        const { api, calls } = fake(() => json({ items: [] }, { headers: { ETag: 'W/"1"' } }));
        const answer = await api.inbox(context);

        const url = calls[0].url;
        expect(url.origin + url.pathname).toBe("https://nc.example.com/v1/inbox");
        expect(Object.fromEntries(url.searchParams)).toEqual({
            key: config.key,
            user: context.user,
            platform: "web",
            locale: "fa",
            version: "1.4.0",
            tags: "android,installed",
        });
        expect(calls[0].init.credentials).toBe("omit");
        expect(answer).toEqual({ body: { items: [] }, etag: 'W/"1"' });
    });

    it("sends the etag and is null when nothing changed", async () => {
        const { api, calls } = fake(() => new Response(null, { status: 304 }));
        expect(await api.inbox(context, 'W/"1"')).toBeNull();
        expect((calls[0].init.headers as Record<string, string>)["If-None-Match"]).toBe('W/"1"');
    });

    it("reports what was done as plain text, so there's no preflight", async () => {
        const { api, calls } = fake(() => new Response(null, { status: 204 }));
        await api.events(context.user, [{ id: "n_1", type: "seen" }, { id: "n_1", type: "click" }]);

        expect(calls[0].url.pathname).toBe("/v1/inbox/events");
        expect(calls[0].init.method).toBe("POST");
        expect(calls[0].init.keepalive).toBe(true);
        expect((calls[0].init.headers as Record<string, string>)["Content-Type"]).toMatch(/^text\/plain/);
        expect(JSON.parse(calls[0].init.body as string)).toEqual({
            user: context.user,
            events: [{ id: "n_1", type: "seen" }, { id: "n_1", type: "click" }],
        });
    });

    it("subscribes with exactly the fields notifycenter takes", async () => {
        const { api, calls } = fake(() => json({ id: "s_1" }, { status: 201 }));
        const subscription = { endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" } };
        await api.subscribe(context, subscription);

        expect(calls[0].url.pathname).toBe("/v1/push/subscriptions");
        expect(JSON.parse(calls[0].init.body as string)).toEqual({
            user: context.user,
            type: "webpush",
            subscription,
            platform: "web",
            locale: "fa",
            version: "1.4.0",
            tags: ["android", "installed"],
        });
    });

    it("unsubscribes by endpoint", async () => {
        const { api, calls } = fake(() => new Response(null, { status: 204 }));
        await api.unsubscribe("https://push.example/abc");
        expect(JSON.parse(calls[0].init.body as string)).toEqual({ type: "webpush", endpoint: "https://push.example/abc" });
    });

    it("sends statistics with or without the id", async () => {
        const { api, calls } = fake(() => json({ accepted: 1 }));
        await api.collect([{ type: "pageview", path: "/" }], {});
        await api.collect([{ type: "event", name: "language: fa" }], { user: context.user });
        await api.collect([{ type: "pageview", path: "/" }], { user: context.user, anonymous: true });

        expect(calls.map(c => JSON.parse(c.init.body as string))).toEqual([
            { events: [{ type: "pageview", path: "/" }] },
            { events: [{ type: "event", name: "language: fa" }], user: context.user },
            { events: [{ type: "pageview", path: "/" }], user: context.user, anonymous: true },
        ]);
    });

    it("reads the web push config", async () => {
        const { api } = fake(() => json({ webPush: { enabled: true, publicKey: "BKey" }, telegram: {} }));
        expect(await api.pushConfig()).toEqual({ webPush: { enabled: true, publicKey: "BKey" } });
    });

    it("turns error answers into NcError", async () => {
        const { api } = fake(() => json({ error: { code: "bad_json", message: "unknown field \"x\"" } }, { status: 400 }));
        const error = await api.unsubscribe("x").catch(e => e);
        expect(error).toBeInstanceOf(NcError);
        expect(error).toMatchObject({ status: 400, code: "bad_json" });
    });

    it("has the key in the stream's address", () => {
        const { api } = fake(() => json({}));
        const url = new URL(api.streamURL(context.user));
        expect(url.pathname).toBe("/v1/stream");
        expect(url.searchParams.get("key")).toBe(config.key);
        expect(url.searchParams.get("user")).toBe(context.user);
    });
});
