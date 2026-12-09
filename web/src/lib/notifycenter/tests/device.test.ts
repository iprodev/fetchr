import { afterEach, describe, expect, it } from "vitest";
import { deviceId, deviceTags, newDeviceId, resetDeviceId, systemOf } from "$lib/notifycenter/device";

const ua = {
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    // an ipad asks for desktop sites and says it's a mac
    ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
    mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    android: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    linux: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    chromeos: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

describe("systemOf", () => {
    it("knows each system", () => {
        expect(systemOf({ userAgent: ua.iphone })).toBe("ios");
        expect(systemOf({ userAgent: ua.android })).toBe("android");
        expect(systemOf({ userAgent: ua.windows })).toBe("windows");
        expect(systemOf({ userAgent: ua.linux })).toBe("linux");
        expect(systemOf({ userAgent: ua.chromeos })).toBe("chromeos");
        expect(systemOf({ userAgent: "something else" })).toBeNull();
    });

    it("tells an ipad from a mac by its touch screen", () => {
        expect(systemOf({ userAgent: ua.ipad, maxTouchPoints: 5 })).toBe("ios");
        expect(systemOf({ userAgent: ua.mac, maxTouchPoints: 0 })).toBe("macos");
        expect(systemOf({ userAgent: ua.mac })).toBe("macos");
    });

    it("uses userAgentData's platform", () => {
        expect(systemOf({ userAgent: "", platform: "Chrome OS" })).toBe("chromeos");
        expect(systemOf({ userAgent: "", platform: "macOS", maxTouchPoints: 0 })).toBe("macos");
        expect(systemOf({ userAgent: "", platform: "Windows" })).toBe("windows");
        expect(systemOf({ userAgent: "", platform: "Android" })).toBe("android");
    });
});

describe("deviceTags", () => {
    it("is the system, and installed when it runs standalone", () => {
        expect(deviceTags({ userAgent: ua.android })).toEqual(["android"]);
        expect(deviceTags({ userAgent: ua.iphone, standalone: true })).toEqual(["ios", "installed"]);
        expect(deviceTags({ userAgent: "?", standalone: true })).toEqual(["installed"]);
        expect(deviceTags({ userAgent: "?" })).toEqual([]);
    });
});

describe("device id", () => {
    afterEach(() => localStorage.clear());

    it("is anon- and random hex", () => {
        const a = newDeviceId();
        expect(a).toMatch(/^anon-[0-9a-f]{32}$/);
        expect(newDeviceId()).not.toBe(a);
    });

    it("is kept in localStorage", () => {
        const id = deviceId();
        expect(localStorage.getItem("nc:device")).toBe(id);
        expect(deviceId()).toBe(id);
    });

    it("replaces anything that isn't an id", () => {
        localStorage.setItem("nc:device", "someone@example.com");
        expect(deviceId()).toMatch(/^anon-[0-9a-f]{32}$/);
    });

    it("is new after a reset", () => {
        const id = deviceId();
        const fresh = resetDeviceId();
        expect(fresh).not.toBe(id);
        expect(deviceId()).toBe(fresh);
    });
});
