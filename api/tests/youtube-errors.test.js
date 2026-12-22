// "fetch.fail" says nothing about its cause, so every path of the youtube
// service that ends with it logs one line about why, with the video and the
// tunnel it went through (deploy/monitor.sh reads those lines too).
// youtube is mocked, nothing goes to the internet.

import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MockAgent } from "undici";
import { Innertube, Utils } from "youtubei.js";

import { env } from "../src/config.js";
import { buildGlobalDispatcher, withService } from "../src/misc/proxy.js";
import { loadSession } from "../src/processing/helpers/youtube-session.js";
import { checkTunnel } from "../src/processing/helpers/youtube-tunnels.js";
import youtube, { tvFallback, resetInnertube } from "../src/processing/services/youtube.js";

const ID = "jNQXAC9IVRw";
const TUNNEL = "socks5://user:password@127.0.0.1:1081";
const IOS_LINK = "https://rr1---sn-ios.googlevideo.com/videoplayback?itag=140&c=IOS";

// what youtubei.js does: an instance (or an error), then the video's info
let create, getBasicInfo;

const instance = (player) => new Innertube({
    context: { client: { userAgent: "ua", visitorData: "visitor" } },
    player,
    http: { fetch },
});

Innertube.create = async (options) => create(options);
Innertube.prototype.getBasicInfo = async (...args) => getBasicInfo(...args);

before(() => {
    buildGlobalDispatcher({
        serviceProxies: `youtube=${TUNNEL}`,
        knownServices: new Set(["youtube"]),
    });
});

beforeEach(() => {
    resetInnertube();
    create = () => instance();
    getBasicInfo = () => assert.fail("not mocked");
});

// what the service logged: each call is one line (node's own warnings go to
// console.error too)
const logOf = (t) => {
    const errors = t.mock.method(console, "error", () => {});
    return () => errors.mock.calls
        .filter(call => String(call.arguments[0]).startsWith("youtube: "))
        .map(call => {
            assert.equal(call.arguments.length, 1);
            assert.doesNotMatch(call.arguments[0], /\n/);
            return call.arguments[0];
        });
}

const request = (options) => withService("youtube", () => youtube({
    id: ID, codec: "h264", quality: "1080", container: "auto", isAudioOnly: true, ...options,
}), TUNNEL);

test("getBasicInfo throwing: the error's class, message and info are logged", async (t) => {
    const log = logOf(t);
    getBasicInfo = () => {
        throw new Utils.InnertubeError(
            "Request to https://www.youtube.com/youtubei/v1/player failed with status code 400",
            '{\n  "error": {\n    "code": 400,\n    "message": "Precondition check failed.",\n    "status": "FAILED_PRECONDITION"\n  }\n}\n'
        );
    };

    assert.deepEqual(await request(), { error: "fetch.fail" });
    // without the proxy's username and password
    assert.deepEqual(log(), [
        `youtube: couldn't get ${ID} with the IOS client through 127.0.0.1:1081: `
        + "InnertubeError: Request to https://www.youtube.com/youtubei/v1/player failed with status code 400, "
        + 'info: { "error": { "code": 400, "message": "Precondition check failed.", "status": "FAILED_PRECONDITION" } }',
    ]);
});

test("a long info (an error page) is shortened, an object is written as json", async (t) => {
    const log = logOf(t);

    getBasicInfo = () => {
        throw new Utils.InnertubeError("failed with status code 429", `<html>\r\n<title>Sorry...</title>${"x".repeat(5000)}`);
    };
    assert.deepEqual(await request(), { error: "fetch.fail" });

    getBasicInfo = () => { throw new Utils.InnertubeError("Unsupported microformat", { type: "Unknown" }); };
    assert.deepEqual(await request(), { error: "fetch.fail" });

    // an info that can't be written as json doesn't get in the way
    const looping = {};
    looping.self = looping;
    getBasicInfo = () => { throw new Utils.InnertubeError("Unsupported microformat", looping); };
    assert.deepEqual(await request(), { error: "fetch.fail" });

    const [ page, object, loop ] = log();
    assert.match(page, /InnertubeError: failed with status code 429, info: <html> <title>Sorry\.\.\.<\/title>x+…$/);
    assert.equal(page.split("info: ")[1].length, 301);
    assert.ok(object.endsWith('InnertubeError: Unsupported microformat, info: {"type":"Unknown"}'), object);
    assert.ok(loop.endsWith("InnertubeError: Unsupported microformat, info: [object Object]"), loop);
});

test("a failed connection is logged with its cause", async (t) => {
    const log = logOf(t);
    getBasicInfo = () => {
        throw new TypeError("fetch failed", {
            cause: Object.assign(new Error("Socket closed"), { name: "SocksClientError", code: "ECONNRESET" }),
        });
    };

    assert.deepEqual(await request(), { error: "fetch.fail" });
    assert.deepEqual(log(), [
        `youtube: couldn't get ${ID} with the IOS client through 127.0.0.1:1081: `
        + "TypeError: fetch failed <- SocksClientError: Socket closed (ECONNRESET)",
    ]);
});

test("no info is logged", async (t) => {
    const log = logOf(t);
    getBasicInfo = () => undefined;

    assert.deepEqual(await request(), { error: "fetch.fail" });
    assert.deepEqual(log(), [
        `youtube: couldn't get ${ID} with the IOS client through 127.0.0.1:1081: youtubei.js returned no info`,
    ]);
});

test("youtube's \"video not available\" stub is logged, and still critical", async (t) => {
    const log = logOf(t);
    getBasicInfo = () => ({
        playability_status: { status: "OK" },
        basic_info: { id: "aQvGIIdgFDM", title: "Video Not Available", author: "", duration: 20, is_live: false },
        streaming_data: { adaptive_formats: [] },
    });

    assert.deepEqual(await request(), { error: "fetch.fail", critical: true });
    assert.deepEqual(log(), [
        `youtube: couldn't get ${ID} with the IOS client through 127.0.0.1:1081: `
        + 'youtube answered with another video (aQvGIIdgFDM, "Video Not Available")',
    ]);
});

test("errors that say what happened themselves aren't logged", async (t) => {
    const log = logOf(t);

    getBasicInfo = () => { throw new Utils.InnertubeError("This video is unavailable", { status: "ERROR" }); };
    assert.deepEqual(await request(), { error: "content.video.unavailable" });

    getBasicInfo = () => { throw new Utils.InnertubeError("no", JSON.stringify({ reason: "This video is private" })); };
    assert.deepEqual(await request(), { error: "content.video.private" });

    assert.deepEqual(log(), []);
});

test("the tv client fallback without a player says why", async (t) => {
    const log = logOf(t);
    const agent = new MockAgent();
    agent.disableNetConnect();
    agent.get("https://rr1---sn-ios.googlevideo.com")
        .intercept({ path: (path) => path.startsWith("/videoplayback"), method: "HEAD" })
        .reply(403, "")
        .persist();

    const fallback = () => withService("youtube", () => tvFallback({
        id: ID, urls: [IOS_LINK], formats: [{ itag: 140 }], dispatcher: agent, customFetch: fetch,
    }), TUNNEL);

    // youtubei.js throws
    create = () => { throw new Utils.PlayerError("Failed to get player id: 503"); };
    assert.deepEqual(await fallback(), { error: "fetch.fail" });

    // or gives an instance that has none
    create = () => instance();
    assert.deepEqual(await fallback(), { error: "fetch.fail" });

    // the player is there, the tv client's request fails
    create = () => instance({ player_id: "abcd1234", signature_timestamp: 20779 });
    agent.get("https://www.youtube.com")
        .intercept({ path: "/youtubei/v1/player?prettyPrint=false", method: "POST" })
        .replyWithError(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));
    assert.deepEqual(await fallback(), { error: "fetch.fail" });

    const lines = log();
    assert.deepEqual(lines.slice(0, 2), [
        `youtube: no player for the tv client fallback of ${ID} through 127.0.0.1:1081: PlayerError: Failed to get player id: 503`,
        `youtube: no player for the tv client fallback of ${ID} through 127.0.0.1:1081: Error: the instance has no player`,
    ]);
    assert.equal(lines.length, 3);
    assert.match(lines[2], new RegExp(
        `^youtube: tv client fallback failed for ${ID} through 127\\.0\\.0\\.1:1081: TypeError: fetch failed <- .*ECONNRESET`
    ));
});

test("a request without a tunnel is logged without one", async (t) => {
    const log = logOf(t);
    getBasicInfo = () => undefined;

    await youtube({ id: ID, codec: "h264", quality: "1080", container: "auto", isAudioOnly: true });
    assert.deepEqual(log(), [
        `youtube: couldn't get ${ID} with the IOS client: youtubei.js returned no info`,
    ]);
});

// src/util/youtube-tunnels.js, which deploy/monitor.sh runs: the result says
// fetch.fail, and the reason is in the log line
test("the check of one tunnel logs why it failed", async (t) => {
    const log = logOf(t);
    getBasicInfo = () => { throw new Utils.InnertubeError("failed with status code 503", "Backend Error"); };

    assert.deepEqual(await checkTunnel(TUNNEL, ID), ["fail", "fetch.fail"]);
    assert.deepEqual(log(), [
        `youtube: couldn't get ${ID} with the IOS client through 127.0.0.1:1081: `
        + "InnertubeError: failed with status code 503, info: Backend Error",
    ]);
});

// last: the session tokens stay loaded for the rest of this file
test("the session client's crash is logged with the tunnel, then the usual client is asked", async (t) => {
    const log = logOf(t);
    const server = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ poToken: "p".repeat(180), contentBinding: "visitor-data" }));
        });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const previous = env.ytSessionServer;
    env.ytSessionServer = `http://127.0.0.1:${server.address().port}/`;
    t.after(() => {
        env.ytSessionServer = previous;
        server.close();
    });
    await loadSession();
    create = () => instance({ player_id: "abcd1234", signature_timestamp: 20779 });

    // the session client's answer makes the service throw, the usual client fails
    getBasicInfo = (id, { client }) => client === "WEB_EMBEDDED" ? { basic_info: {} } : undefined;

    assert.deepEqual(await request({ quality: "max", isAudioOnly: false }), { error: "fetch.fail" });
    const [ session, usual ] = log();
    assert.match(session, new RegExp(`^youtube: the session client failed for ${ID} through 127\\.0\\.0\\.1:1081: TypeError: `));
    assert.equal(usual, `youtube: couldn't get ${ID} with the IOS client through 127.0.0.1:1081: youtubei.js returned no info`);
});
