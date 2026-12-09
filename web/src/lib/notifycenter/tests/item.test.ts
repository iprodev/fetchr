import { describe, expect, it } from "vitest";
import {
    directionOf,
    parseAppearance,
    parseInbox,
    parseItem,
    showsOnce,
    wantsShowing,
    type NcItem,
} from "$lib/notifycenter/item";

const base = "https://fetchr.example";

// an item as /v1/inbox sends it
const raw = (fields: Record<string, unknown> = {}) => ({
    id: "n_1",
    display: "toast",
    level: "info",
    title: "hello",
    text: "plain text",
    html: "<p>plain text</p>",
    locale: "en",
    priority: 0,
    dismissible: true,
    createdAt: "2026-12-01T00:00:00Z",
    state: { seen: false, read: false, clicked: false, dismissed: false },
    ...fields,
});

const item = (fields: Record<string, unknown> = {}) => parseItem(raw(fields), base) as NcItem;

describe("parseItem", () => {
    it("reads every field", () => {
        const parsed = parseItem(raw({
            display: "banner",
            level: "warning",
            title: "  youtube is down  ",
            html: '<p>see <a href="https://status.example">status</a></p><script>x</script>',
            url: "/settings",
            imageUrl: "https://cdn.example/a.png",
            actions: [
                { id: "a", label: "open", url: "https://example.com" },
                { id: "b", label: "bad link", url: "javascript:alert(1)" },
                { label: "  " },
            ],
            dismissible: false,
            priority: 5,
            appearance: { position: "bottom", size: "large", duration: 30, delay: 2 },
            state: { seen: true, clicked: true },
        }), base);

        expect(parsed).toEqual({
            id: "n_1",
            display: "banner",
            level: "warning",
            title: "youtube is down",
            html: '<p>see <a href="https://status.example/" rel="noopener noreferrer nofollow" target="_blank">status</a></p>',
            text: "plain text",
            dir: "ltr",
            lang: "en",
            image: "https://cdn.example/a.png",
            url: "https://fetchr.example/settings",
            actions: [
                { id: "a", label: "open", url: "https://example.com/" },
                { id: "b", label: "bad link", url: null },
            ],
            dismissible: false,
            priority: 5,
            appearance: { position: "bottom", size: "large", duration: 30, delay: 2 },
            state: { seen: true, read: false, clicked: true, dismissed: false },
        });
    });

    it("is right to left for persian, kurdish and arabic", () => {
        expect(item({ locale: "fa" }).dir).toBe("rtl");
        expect(item({ locale: "ckb" }).dir).toBe("rtl");
        expect(item({ locale: "ar-EG" }).dir).toBe("rtl");
        expect(item({ locale: "ru" }).dir).toBe("ltr");
        // what notifycenter says wins
        expect(item({ locale: "en", dir: "rtl" }).dir).toBe("rtl");
        expect(item({ locale: "fa", dir: "ltr" }).dir).toBe("ltr");
    });

    it("keeps at most three actions", () => {
        const actions = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}`, label: `a${i}` }));
        expect(item({ actions }).actions).toHaveLength(3);
    });

    it("opens only http(s) links", () => {
        expect(item({ url: "javascript:alert(1)" }).url).toBeNull();
        expect(item({ imageUrl: "data:image/png;base64,AAAA" }).image).toBeNull();
    });

    it("skips what it can't show", () => {
        expect(parseItem(raw({ id: "" }), base)).toBeNull();
        expect(parseItem(raw({ id: "../x" }), base)).toBeNull();
        expect(parseItem(raw({ title: "  " }), base)).toBeNull();
        expect(parseItem(raw({ display: "popup" }), base)).toBeNull();
        expect(parseItem(null, base)).toBeNull();
        expect(parseItem([], base)).toBeNull();
    });

    it("falls back for unknown values", () => {
        const parsed = item({ level: "panic", dismissible: undefined });
        expect(parsed.level).toBe("info");
        expect(parsed.dismissible).toBe(true);
    });
});

describe("parseAppearance", () => {
    it("has defaults for each display", () => {
        expect(parseAppearance("toast", undefined))
            .toEqual({ position: "top-end", size: "medium", duration: 6, delay: 0 });
        expect(parseAppearance("banner", {}))
            .toEqual({ position: "top", size: "medium", duration: 0, delay: 0 });
        expect(parseAppearance("modal", null))
            .toEqual({ position: "center", size: "medium", duration: 0, delay: 0 });
    });

    it("takes only positions of that display", () => {
        expect(parseAppearance("toast", { position: "bottom-start" }).position).toBe("bottom-start");
        expect(parseAppearance("toast", { position: "center" }).position).toBe("top-end");
        expect(parseAppearance("banner", { position: "top-end" }).position).toBe("top");
        expect(parseAppearance("modal", { position: "bottom" }).position).toBe("bottom");
    });

    it("keeps times between 0 and an hour", () => {
        expect(parseAppearance("toast", { duration: 0 }).duration).toBe(0);
        expect(parseAppearance("toast", { duration: -5, delay: 99999 }))
            .toMatchObject({ duration: 0, delay: 3600 });
        expect(parseAppearance("toast", { duration: "10" }).duration).toBe(6);
        expect(parseAppearance("banner", { duration: 2.6 }).duration).toBe(3);
    });
});

describe("parseInbox", () => {
    it("reads items, the poll interval and analytics", () => {
        const inbox = parseInbox({
            items: [raw(), raw({ id: "n_2", display: "nope" }), raw({ id: "n_3", display: "modal" })],
            unread: 2,
            pollAfter: 5,
            analytics: true,
        }, base);

        expect(inbox.items.map(i => i.id)).toEqual(["n_1", "n_3"]);
        expect(inbox.pollAfter).toBe(15);
        expect(inbox.analytics).toBe(true);
    });

    it("has defaults", () => {
        expect(parseInbox({}, base)).toEqual({ items: [], pollAfter: 60, analytics: false });
        expect(parseInbox("nope", base)).toEqual({ items: [], pollAfter: 60, analytics: false });
    });
});

describe("wantsShowing", () => {
    const state = (s: Record<string, boolean>) => ({ seen: false, read: false, clicked: false, dismissed: false, ...s });

    it("shows a toast until it was seen", () => {
        expect(wantsShowing(item())).toBe(true);
        expect(wantsShowing(item({ state: state({ seen: true }) }))).toBe(false);
    });

    it("shows a banner until it's closed", () => {
        expect(wantsShowing(item({ display: "banner", state: state({ seen: true, clicked: true }) }))).toBe(true);
        expect(wantsShowing(item({ display: "banner", state: state({ dismissed: true }) }))).toBe(false);
    });

    it("shows a banner or dialog with a duration once", () => {
        const timed = item({ display: "banner", appearance: { duration: 10 } });
        expect(showsOnce(timed)).toBe(true);
        expect(wantsShowing(timed)).toBe(true);
        expect(wantsShowing(item({ display: "modal", appearance: { duration: 10 }, state: state({ seen: true }) }))).toBe(false);
    });

    it("shows a dialog until it's closed, or its link was opened", () => {
        expect(wantsShowing(item({ display: "modal", state: state({ seen: true }) }))).toBe(true);
        expect(wantsShowing(item({ display: "modal", state: state({ clicked: true }) }))).toBe(false);
        // one that can't be closed stays
        expect(wantsShowing(item({ display: "modal", dismissible: false, state: state({ clicked: true }) }))).toBe(true);
    });

    it("never shows inbox-only notifications (fetchr has no inbox)", () => {
        expect(wantsShowing(item({ display: "inbox" }))).toBe(false);
    });
});

describe("directionOf", () => {
    it("knows right-to-left languages", () => {
        expect(["fa", "fa-IR", "ar", "ckb", "ku-Arab", "he", "ur"].map(directionOf)).toEqual(Array(7).fill("rtl"));
        expect(["en", "ru", "ku", ""].map(directionOf)).toEqual(Array(4).fill("ltr"));
    });
});
