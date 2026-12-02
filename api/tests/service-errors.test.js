import { test } from "node:test";
import assert from "node:assert/strict";
import { Innertube } from "youtubei.js";

import match from "../src/processing/match.js";

// youtube's headers got bigger than node's default limit: undici's fetch
// fails with "fetch failed", and the reason is only in its cause
const headersOverflow = () => new TypeError("fetch failed", {
    cause: Object.assign(new Error("Headers Overflow Error"), {
        name: "HeadersOverflowError",
        code: "UND_ERR_HEADERS_OVERFLOW",
    }),
});

test("a service that throws is a critical error, and the real error is logged", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    Innertube.create = async () => { throw headersOverflow(); };

    const link = "https://www.youtube.com/watch?v=9bZkp7q19f0";
    const response = await match({
        host: "youtube",
        patternMatch: { id: "9bZkp7q19f0" },
        params: {
            url: new URL(link),
            videoQuality: "1080",
            youtubeVideoCodec: "h264",
            youtubeVideoContainer: "auto",
            downloadMode: "auto",
            filenameStyle: "basic",
        },
    });

    // what the user gets doesn't change
    assert.equal(response.body.status, "error");
    assert.equal(response.body.error.code, "error.api.fetch.critical");

    // the log says why
    const logged = errors.mock.calls.map(c => c.arguments.join(" "));
    assert.ok(
        logged.includes("youtube: TypeError: fetch failed <- HeadersOverflowError: Headers Overflow Error (UND_ERR_HEADERS_OVERFLOW)"),
        logged.join("\n")
    );
    // with where it happened
    assert.ok(logged.some(line => line.includes("    at ")));
});
