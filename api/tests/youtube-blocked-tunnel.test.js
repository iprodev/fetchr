// a tunnel whose ip youtube itself still answers, but googlevideo refuses
// every file link of (403), for the ios client and the tv client fallback:
// it's blocked like with youtube's bot check. the request goes on through the
// next tunnel, lightwarp gives the blocked one a new account, and a refused
// link is never handed out. nothing goes to the internet.

import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MockAgent } from "undici";
import { Innertube } from "youtubei.js";

import { env } from "../src/config.js";
import {
    buildGlobalDispatcher,
    withService,
    currentProxy,
    retryBlocked,
    isBlocked,
    resetProxyState,
} from "../src/misc/proxy.js";
import * as Lightwarp from "../src/misc/lightwarp.js";
import { ipBlocked } from "../src/processing/match.js";
import { tvFallback, resetInnertube } from "../src/processing/services/youtube.js";

// innertube instances like youtubei.js makes them, with youtube's player
Innertube.create = async (options = {}) => new Innertube({
    context: { client: { userAgent: "ua", visitorData: "visitor" } },
    api_key: "key",
    api_version: "v1",
    account_index: 0,
    player: options.retrieve_player
        ? { player_id: "abcd1234", signature_timestamp: 20779 }
        : undefined,
    http: { fetch: options.fetch },
});

const A = "socks5://127.0.0.1:1080";
const B = "socks5://127.0.0.1:1081";

const ID = "9bZkp7q19f0";
const IOS_LINK = "https://rr1---sn-ios.googlevideo.com/videoplayback?itag=136&c=IOS";
const IOS_AUDIO = "https://rr1---sn-ios.googlevideo.com/videoplayback?itag=140&c=IOS";
const TV_LINK = "https://rr1---sn-tv.googlevideo.com/videoplayback?itag=136&c=TVHTML5";
const TV_AUDIO = "https://rr1---sn-tv.googlevideo.com/videoplayback?itag=140&c=TVHTML5";
const formats = [{ itag: 136 }, { itag: 140 }];

// youtube and googlevideo as one tunnel sees them: links answered with
// "status" (403: refused), for the ios client's links and the tv client's
const tunnel = ({ ios, tv }) => {
    const agent = new MockAgent();
    agent.disableNetConnect();

    agent.get("https://rr1---sn-ios.googlevideo.com")
        .intercept({ path: (path) => path.startsWith("/videoplayback"), method: "HEAD" })
        .reply(ios, "")
        .persist();

    agent.get("https://rr1---sn-tv.googlevideo.com")
        .intercept({ path: (path) => path.startsWith("/videoplayback"), method: "HEAD" })
        .reply(tv, "")
        .persist();

    agent.get("https://www.youtube.com")
        .intercept({ path: "/youtubei/v1/player?prettyPrint=false", method: "POST" })
        .reply(200, {
            playabilityStatus: { status: "OK" },
            streamingData: { adaptiveFormats: [{ itag: 136, url: TV_LINK }, { itag: 140, url: TV_AUDIO }] },
        }, { headers: { "content-type": "application/json" } })
        .persist();

    return agent;
}

// lightwarp's api, as far as fetchr uses it: tunnel n listens on 1079 + n
const fakeLightwarp = async (t) => {
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        res.setHeader("content-type", "application/json");

        if (req.method === "GET" && req.url === "/api/status") {
            return res.end(JSON.stringify({ slots: [1, 2].map(index => ({
                index, socks: `0.0.0.0:${1079 + index}`, healthy: true,
            })) }));
        }
        const replace = req.url.match(/^\/api\/slots\/(\d+)\/replace$/);
        if (req.method === "POST" && replace) {
            return res.end(JSON.stringify({ index: Number(replace[1]), exit_ip: "2a09:bac5::1" }));
        }
        res.statusCode = 404;
        res.end("{}");
    });

    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const previous = [env.lightwarpURL, env.lightwarpToken];
    env.lightwarpURL = `http://127.0.0.1:${server.address().port}/`;
    env.lightwarpToken = "secret";
    Lightwarp.resetLightwarp();
    const stop = Lightwarp.setup();

    t.after(() => {
        stop();
        [env.lightwarpURL, env.lightwarpToken] = previous;
        server.close();
    });
    return requests;
}

// the listener doesn't wait for lightwarp
const settle = async (requests, count) => {
    for (let i = 0; i < 100 && requests.length < count; i++) {
        await new Promise(r => setTimeout(r, 10));
    }
}

// the request's links, through whichever tunnel it's on now, retried like
// match.js does it for youtube
const linksThrough = (tunnels, first) => withService("youtube", () => retryBlocked(
    () => tvFallback({
        id: ID,
        urls: [IOS_LINK, IOS_AUDIO],
        formats,
        dispatcher: tunnels[currentProxy()],
        customFetch: fetch,
    }),
    ipBlocked,
), first);

before(() => {
    buildGlobalDispatcher({
        serviceProxies: `youtube=${A}|${B}`,
        knownServices: new Set(["youtube"]),
    });
});

beforeEach(() => {
    resetProxyState();
    resetInnertube();
});

test("ios 403 and tv 403: the next tunnel is used, and the blocked one gets a new account", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    t.mock.method(console, "log", () => {});
    const requests = await fakeLightwarp(t);

    const tunnels = {
        [A]: tunnel({ ios: 403, tv: 403 }),
        [B]: tunnel({ ios: 200, tv: 200 }),
    };

    const links = await linksThrough(tunnels, A);

    // tunnel B's links, which googlevideo takes
    assert.deepEqual(links, [IOS_LINK, IOS_AUDIO]);

    const logged = errors.mock.calls.map(c => String(c.arguments[0]));
    assert.ok(logged.includes(`youtube: googlevideo refuses the ios and tv links of ${ID} through 127.0.0.1:1080 (403), its ip is blocked`));
    assert.ok(logged.includes("youtube: 127.0.0.1:1080 is blocked, trying 127.0.0.1:1081"));

    // lightwarp replaces tunnel 1 (port 1080), and only that one
    await settle(requests, 2);
    assert.deepEqual(requests, ["GET /api/status", "POST /api/slots/1/replace"]);
    // with its new ip it's used like the others again
    assert.equal(isBlocked(A), false);
    assert.equal(isBlocked(B), false);
});

test("when googlevideo refuses the links on every tunnel, no link is returned", async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "log", () => {});
    const requests = await fakeLightwarp(t);

    const tunnels = {
        [A]: tunnel({ ios: 403, tv: 403 }),
        [B]: tunnel({ ios: 403, tv: 403 }),
    };

    // the error youtube's bot check gives, never a refused link
    assert.deepEqual(await linksThrough(tunnels, A), { error: "youtube.login" });

    await settle(requests, 4);
    assert.deepEqual(requests.filter(r => r.startsWith("POST")).sort(), [
        "POST /api/slots/1/replace",
        "POST /api/slots/2/replace",
    ]);
});

test("ios 403 with working tv links is the video, not the tunnel: nothing is blocked", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const requests = await fakeLightwarp(t);

    const tunnels = {
        [A]: tunnel({ ios: 403, tv: 200 }),
        [B]: tunnel({ ios: 200, tv: 200 }),
    };

    assert.deepEqual(await linksThrough(tunnels, A), [TV_LINK, TV_AUDIO]);
    assert.equal(isBlocked(A), false);
    await settle(requests, 1);
    assert.deepEqual(requests, []);
    assert.equal(errors.mock.callCount(), 0);
});
