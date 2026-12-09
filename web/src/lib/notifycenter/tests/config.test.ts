import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "$lib/notifycenter/config";

// made-up keys only
const key = "pk_ExampleExampleExample1";

describe("parseConfig", () => {
    afterEach(() => vi.restoreAllMocks());

    it("takes a server and a public key", () => {
        expect(parseConfig({ server: "https://nc.example.com/", key }))
            .toEqual({ server: "https://nc.example.com", key });
    });

    it("keeps a path and drops trailing slashes", () => {
        expect(parseConfig({ server: "https://example.com/nc//", key })?.server)
            .toBe("https://example.com/nc");
    });

    it("refuses a secret key and says why", () => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        expect(parseConfig({ server: "https://nc.example.com", key: "sk_ExampleExampleExample1" })).toBeNull();
        expect(error).toHaveBeenCalledOnce();
        // the key itself is never logged
        expect(String(error.mock.calls[0])).not.toContain("ExampleExample");
    });

    it("refuses keys that aren't public keys", () => {
        for (const bad of ["", "pk_", "pk_short", "ExampleExampleExample1", "pk_Example Example", 42]) {
            expect(parseConfig({ server: "https://nc.example.com", key: bad })).toBeNull();
        }
    });

    it("wants https, or http on this computer", () => {
        expect(parseConfig({ server: "http://nc.example.com", key })).toBeNull();
        expect(parseConfig({ server: "ftp://nc.example.com", key })).toBeNull();
        expect(parseConfig({ server: "javascript:alert(1)", key })).toBeNull();
        expect(parseConfig({ server: "http://localhost:4000", key })?.server).toBe("http://localhost:4000");
        expect(parseConfig({ server: "http://127.0.0.1:4000", key })?.server).toBe("http://127.0.0.1:4000");
    });

    it("refuses credentials, queries and fragments in the address", () => {
        expect(parseConfig({ server: "https://user:pass@nc.example.com", key })).toBeNull();
        expect(parseConfig({ server: "https://nc.example.com/?a=1", key })).toBeNull();
        expect(parseConfig({ server: "https://nc.example.com/#x", key })).toBeNull();
    });

    it("is off for anything else", () => {
        for (const bad of [null, undefined, "", [], {}, { server: "https://nc.example.com" }, { key }]) {
            expect(parseConfig(bad)).toBeNull();
        }
    });
});
