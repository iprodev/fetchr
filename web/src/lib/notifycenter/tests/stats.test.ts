import { describe, expect, it } from "vitest";
import { asksNotToTrack, eventName, pagePath, referrerOrigin } from "$lib/notifycenter/stats-utils";

describe("pagePath", () => {
    it("is the route's name", () => {
        expect(pagePath("/")).toBe("/");
        expect(pagePath("/settings/privacy")).toBe("/settings/privacy");
        expect(pagePath("/(group)/about/[page]", { page: "privacy" })).toBe("/about/privacy");
    });

    it("never has what someone typed or pasted", () => {
        expect(pagePath("/about/[page]", { page: "https://youtube.com/watch?v=x" })).toBe("/about/[page]");
        expect(pagePath("/updates/[[version]]", { version: "user@example.com" })).toBe("/updates/[[version]]");
        expect(pagePath("/files/[...rest]", { rest: "a/b/c" })).toBe("/files/[...rest]");
        expect(pagePath("/about/[page]", {})).toBe("/about/[page]");
    });

    it("is /not-found for pages fetchr doesn't have", () => {
        expect(pagePath(null)).toBe("/not-found");
        expect(pagePath(undefined)).toBe("/not-found");
    });
});

describe("referrerOrigin", () => {
    const own = "https://fetchr.example";

    it("is only the origin", () => {
        expect(referrerOrigin("https://www.google.com/search?q=secret", own)).toBe("https://www.google.com");
        expect(referrerOrigin("http://example.com/a/b#c", own)).toBe("http://example.com");
    });

    it("is empty for this site, nothing, or other schemes", () => {
        expect(referrerOrigin("https://fetchr.example/settings", own)).toBe("");
        expect(referrerOrigin("", own)).toBe("");
        expect(referrerOrigin("android-app://com.google.android.gm/", own)).toBe("");
        expect(referrerOrigin("not a url", own)).toBe("");
    });
});

describe("asksNotToTrack", () => {
    it("respects do not track and global privacy control", () => {
        expect(asksNotToTrack({ doNotTrack: "1" })).toBe(true);
        expect(asksNotToTrack({ doNotTrack: "yes" })).toBe(true);
        expect(asksNotToTrack({ msDoNotTrack: "1" })).toBe(true);
        expect(asksNotToTrack({}, { doNotTrack: "1" })).toBe(true);
        expect(asksNotToTrack({ globalPrivacyControl: true })).toBe(true);
    });

    it("is false otherwise", () => {
        expect(asksNotToTrack({})).toBe(false);
        expect(asksNotToTrack({ doNotTrack: "0", globalPrivacyControl: false })).toBe(false);
        expect(asksNotToTrack({ doNotTrack: "unspecified" }, { doNotTrack: null })).toBe(false);
    });
});

describe("eventName", () => {
    it("keeps names notifycenter takes", () => {
        expect(eventName("install: pwa")).toBe("install: pwa");
        expect(eventName("language: fa")).toBe("language: fa");
        expect(eventName("appearance: dark")).toBe("appearance: dark");
        expect(eventName("زبان: فارسی")).toBe("زبان: فارسی");
    });

    it("drops other characters and long tails", () => {
        expect(eventName("a<b>/c?")).toBe("abc");
        expect(eventName("x".repeat(100))).toHaveLength(80);
        expect(eventName("  ")).toBe("");
        // matches notifycenter's own rule
        expect(eventName("a-b_c.d e:f")).toMatch(/^[\p{L}\p{N}_.\- :]{1,80}$/u);
    });
});
