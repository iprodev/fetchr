import { describe, expect, it } from "vitest";
import { clickTarget, notificationOptions, parsePush } from "$lib/notifycenter/push-payload";
import { subscriptionBody } from "$lib/notifycenter/api";

const origin = "https://fetchr.example";

const message = (fields: Record<string, unknown> = {}) => ({
    nc: 1,
    id: "n_1",
    title: "new: something",
    body: "line one\nline two",
    level: "info",
    display: "toast",
    dir: "ltr",
    lang: "en",
    url: "https://fetchr.example/updates",
    image: "https://cdn.example/a.png",
    actions: [{ id: "a", label: "read", url: "/about/general" }],
    track: { key: "pk_ExampleExampleExample1", user: "anon-0", hash: "" },
    delivery: "d_signed",
    ...fields,
});

describe("parsePush", () => {
    it("reads notifycenter's message", () => {
        expect(parsePush(message(), origin)).toEqual({
            id: "n_1",
            title: "new: something",
            body: "line one\nline two",
            level: "info",
            display: "toast",
            dir: "ltr",
            lang: "en",
            url: "https://fetchr.example/updates",
            image: "https://cdn.example/a.png",
            actions: [{ label: "read", url: "https://fetchr.example/about/general" }],
            delivery: "d_signed",
        });
    });

    it("ignores pushes from anything else", () => {
        expect(parsePush({ ...message(), nc: undefined }, origin)).toBeNull();
        expect(parsePush({ title: "x" }, origin)).toBeNull();
        expect(parsePush(null, origin)).toBeNull();
        expect(parsePush(message({ id: "" }), origin)).toBeNull();
        expect(parsePush(message({ title: "" }), origin)).toBeNull();
    });

    it("takes the app's name when there's no title", () => {
        expect(parsePush(message({ title: "", appName: "fetchr" }), origin)?.title).toBe("fetchr");
    });

    it("opens only http(s) links", () => {
        const push = parsePush(message({
            url: "javascript:alert(1)",
            image: "data:image/png;base64,AAAA",
            actions: [{ label: "x", url: "intent://x" }, { label: "" }],
        }), origin);
        expect(push?.url).toBeNull();
        expect(push?.image).toBeNull();
        expect(push?.actions).toEqual([{ label: "x", url: null }]);
    });

    it("is right to left when it says so", () => {
        expect(parsePush(message({ dir: "rtl", lang: "fa" }), origin)?.dir).toBe("rtl");
        expect(parsePush(message({ dir: "sideways" }), origin)?.dir).toBe("auto");
    });
});

describe("notificationOptions", () => {
    it("shows everything, with fetchr's icon", () => {
        const push = parsePush(message({ dir: "rtl", lang: "fa" }), origin)!;
        const options = notificationOptions(push);
        expect(options).toMatchObject({
            body: "line one\nline two",
            dir: "rtl",
            lang: "fa",
            tag: "nc-n_1",
            icon: "/icons/android-chrome-192x192.png",
            image: "https://cdn.example/a.png",
            actions: [{ action: "nc-0", title: "read" }],
            requireInteraction: false,
            data: push,
        });
    });

    it("keeps dialogs and errors until they're handled", () => {
        expect(notificationOptions(parsePush(message({ display: "modal" }), origin)!).requireInteraction).toBe(true);
        expect(notificationOptions(parsePush(message({ level: "error" }), origin)!).requireInteraction).toBe(true);
    });
});

describe("clickTarget", () => {
    const push = parsePush(message(), origin)!;

    it("is the button's link, the notification's link, or fetchr", () => {
        expect(clickTarget(push, "nc-0", origin)).toBe("https://fetchr.example/about/general");
        expect(clickTarget(push, "", origin)).toBe("https://fetchr.example/updates");
        expect(clickTarget(push, "nc-2", origin)).toBe("https://fetchr.example/updates");
        expect(clickTarget({ ...push, url: null }, "", origin)).toBe("https://fetchr.example/");
    });
});

describe("subscriptionBody", () => {
    const keys = { p256dh: "BPublicKeyExample", auth: "AuthExample" };

    it("is only the endpoint and the keys", () => {
        const endpoint = "https://push.example/abc";
        const subscription = {
            endpoint,
            expirationTime: null,
            keys,
            toJSON: () => ({ endpoint, expirationTime: null, keys, extra: 1 }),
        } as unknown as PushSubscription;

        expect(subscriptionBody(subscription)).toEqual({ endpoint: "https://push.example/abc", keys });
    });

    it("is null without keys", () => {
        expect(subscriptionBody({ endpoint: "https://push.example/abc" })).toBeNull();
        expect(subscriptionBody({ keys })).toBeNull();
    });
});
