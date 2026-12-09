import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MockAgent } from "undici";
import { Innertube } from "youtubei.js";

import { env } from "../src/config.js";
import { loadSession, getYouTubeSession } from "../src/processing/helpers/youtube-session.js";
import { cloneInnertube, tvFallback, resetInnertube } from "../src/processing/services/youtube.js";

// innertube instances like youtubei.js makes them, without the network:
// with youtube's player only when it's asked for
const created = [];
let failCreate = false;

Innertube.create = async (options = {}) => {
    created.push(options);
    if (failCreate) throw new Error("couldn't get the player");

    return new Innertube({
        context: { client: { userAgent: "ua", visitorData: "visitor" } },
        api_key: "key",
        api_version: "v1",
        account_index: 0,
        player: options.retrieve_player
            ? { player_id: "abcd1234", signature_timestamp: 20779 }
            : undefined,
        http: { fetch: options.fetch },
    });
}

const IOS_LINK = "https://rr1---sn-ios.googlevideo.com/videoplayback?itag=136&c=IOS";
const IOS_AUDIO = "https://rr1---sn-ios.googlevideo.com/videoplayback?itag=140&c=IOS";
const TV_LINK = "https://rr1---sn-tv.googlevideo.com/videoplayback?itag=136&c=TVHTML5";
const TV_AUDIO = "https://rr1---sn-tv.googlevideo.com/videoplayback?itag=140&c=TVHTML5";

// youtube: refuses the ios client's links, and the tv client has its own,
// which googlevideo takes (or refuses as well, when it blocks the ip)
const youtube = (playerResponse, { tvStatus = 200 } = {}) => {
    const agent = new MockAgent();
    agent.disableNetConnect();

    agent.get("https://rr1---sn-ios.googlevideo.com")
        .intercept({ path: (path) => path.startsWith("/videoplayback"), method: "HEAD" })
        .reply(403, "")
        .persist();

    agent.get("https://rr1---sn-tv.googlevideo.com")
        .intercept({ path: (path) => path.startsWith("/videoplayback"), method: "HEAD" })
        .reply(tvStatus, "")
        .persist();

    agent.get("https://www.youtube.com")
        .intercept({ path: "/youtubei/v1/player?prettyPrint=false", method: "POST" })
        .reply(200, playerResponse, { headers: { "content-type": "application/json" } })
        .persist();

    return agent;
}

const tvPlayer = {
    playabilityStatus: { status: "OK" },
    streamingData: {
        adaptiveFormats: [
            { itag: 136, url: TV_LINK },
            { itag: 140, url: TV_AUDIO },
        ],
    },
};

const formats = [{ itag: 136 }, { itag: 140 }];

const quietErrors = (t) => t.mock.method(console, "error", () => {});

test("the tv client fallback gets a player when the shared instance has none", async (t) => {
    const errors = quietErrors(t);
    resetInnertube();
    created.length = 0;

    // made before any session tokens or cookies: no player
    assert.equal(getYouTubeSession(), undefined);
    const yt = await cloneInnertube(fetch, false);
    assert.equal(yt.session.player, undefined);
    assert.equal(created.at(-1).retrieve_player, false);

    const dispatcher = youtube(tvPlayer);
    const urls = await tvFallback({
        id: "9bZkp7q19f0", urls: [IOS_LINK, IOS_AUDIO], formats, dispatcher, customFetch: fetch,
    });

    assert.deepEqual(urls, [TV_LINK, TV_AUDIO]);
    // an instance with a player, just for the fallback
    assert.equal(created.length, 2);
    assert.equal(created[1].retrieve_player, true);

    // it's kept for the next videos
    assert.deepEqual(
        await tvFallback({ id: "kJQP7kiw5Fk", urls: [IOS_LINK], formats: [{ itag: 136 }], dispatcher, customFetch: fetch }),
        [TV_LINK]
    );
    assert.equal(created.length, 2);
    assert.equal(errors.mock.callCount(), 0);
});

test("the fallback gives up quietly when the player can't be had", async (t) => {
    const errors = quietErrors(t);
    resetInnertube();
    created.length = 0;

    failCreate = true;
    t.after(() => failCreate = false);

    const dispatcher = youtube(tvPlayer);
    const urls = await tvFallback({
        id: "9bZkp7q19f0", urls: [IOS_LINK], formats: [{ itag: 136 }], dispatcher, customFetch: fetch,
    });

    // never the refused ios links: an error, and a log line
    assert.deepEqual(urls, { error: "fetch.fail" });
    assert.equal(errors.mock.callCount(), 1);
    assert.match(String(errors.mock.calls[0].arguments[0]), /player for the tv client fallback/);

    // tried again next time
    failCreate = false;
    assert.deepEqual(
        await tvFallback({ id: "9bZkp7q19f0", urls: [IOS_LINK], formats: [{ itag: 136 }], dispatcher, customFetch: fetch }),
        [TV_LINK]
    );
});

test("the fallback says so when the tv client has no links", async (t) => {
    const errors = quietErrors(t);
    resetInnertube();

    const dispatcher = youtube({ playabilityStatus: { status: "UNPLAYABLE" } });
    const urls = await tvFallback({
        id: "9bZkp7q19f0", urls: [IOS_LINK], formats: [{ itag: 136 }], dispatcher, customFetch: fetch,
    });

    assert.deepEqual(urls, { error: "fetch.fail" });
    assert.ok(errors.mock.calls.some(c => String(c.arguments[0]) === "youtube: tv client fallback had no links for 9bZkp7q19f0"));
});

test("when googlevideo refuses the tv client's links too, the ip is blocked and no link is returned", async (t) => {
    const errors = quietErrors(t);
    resetInnertube();

    const dispatcher = youtube(tvPlayer, { tvStatus: 403 });
    const result = await tvFallback({
        id: "9bZkp7q19f0", urls: [IOS_LINK, IOS_AUDIO], formats, dispatcher, customFetch: fetch,
    });

    // like youtube's bot check: match.js tries the next tunnel
    assert.deepEqual(result, { error: "youtube.login" });
    assert.ok(errors.mock.calls.some(c =>
        String(c.arguments[0]) === "youtube: googlevideo refuses the ios and tv links of 9bZkp7q19f0 (403), its ip is blocked"
    ));
});

test("links that work are kept, without asking for a player", async (t) => {
    resetInnertube();
    created.length = 0;

    const agent = new MockAgent();
    agent.disableNetConnect();
    agent.get("https://rr1---sn-ios.googlevideo.com")
        .intercept({ path: (path) => path.startsWith("/videoplayback"), method: "HEAD" })
        .reply(200, "");

    assert.deepEqual(
        await tvFallback({ id: "9bZkp7q19f0", urls: [IOS_LINK], formats: [{ itag: 136 }], dispatcher: agent, customFetch: fetch }),
        [IOS_LINK]
    );
    assert.equal(created.length, 0);
});

// behaves like bgutil's po token provider
const sessionServer = () => http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ poToken: "p".repeat(180), contentBinding: "visitor-data" }));
    });
});

// last: the session tokens stay loaded for the rest of this file
test("an instance made before the session tokens loaded is made again once they're there", async (t) => {
    resetInnertube();
    created.length = 0;

    // the first request after a restart, before the tokens loaded
    const first = await cloneInnertube(fetch, false);
    assert.equal(first.session.player, undefined);
    assert.equal(created.length, 1);

    // still no tokens: the same instance
    await cloneInnertube(fetch, false);
    assert.equal(created.length, 1);

    const server = sessionServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const previous = env.ytSessionServer;
    env.ytSessionServer = `http://127.0.0.1:${server.address().port}/`;
    t.after(() => {
        env.ytSessionServer = previous;
        server.close();
    });

    await loadSession();
    assert.ok(getYouTubeSession()?.potoken);

    // the tokens are there: made again, with a player, not 15 minutes later
    const second = await cloneInnertube(fetch, false);
    assert.equal(created.length, 2);
    assert.equal(created[1].retrieve_player, true);
    assert.equal(second.session.player.player_id, "abcd1234");

    // and then kept
    await cloneInnertube(fetch, false);
    assert.equal(created.length, 2);
});
