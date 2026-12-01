import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { MockAgent } from "undici";
import { Innertube } from "youtubei.js";

import { env } from "../src/config.js";
import { loadSession } from "../src/processing/helpers/youtube-session.js";
import youtube, { resetInnertube } from "../src/processing/services/youtube.js";

const ID = "dQw4w9WgXcQ";
const CDN = "https://rr1---sn-test.googlevideo.com";

// a format like youtube.js gives it
const format = (itag, mime, { width, height, bitrate = 1000 } = {}) => ({
    itag,
    mime_type: mime,
    content_length: "1000",
    has_video: mime.startsWith("video"),
    has_audio: mime.startsWith("audio"),
    width,
    height,
    bitrate,
    url: `${CDN}/videoplayback?itag=${itag}`,
});

const h264 = [
    format(137, 'video/mp4; codecs="avc1.640028"', { width: 1920, height: 1080, bitrate: 4000 }),
    format(136, 'video/mp4; codecs="avc1.4d401f"', { width: 1280, height: 720, bitrate: 2000 }),
    format(140, 'audio/mp4; codecs="mp4a.40.2"', { bitrate: 130 }),
];
const av1Video = format(401, 'video/mp4; codecs="av01.0.12M.08"', { width: 3840, height: 2160, bitrate: 9000 });
const vp9Video = format(313, 'video/webm; codecs="vp9"', { width: 3840, height: 2160, bitrate: 9500 });
const opus = format(251, 'audio/webm; codecs="opus"', { bitrate: 140 });

const answer = (formats) => ({
    playability_status: { status: "OK" },
    basic_info: { id: ID, title: "a video", author: "someone", duration: 212, is_live: false },
    streaming_data: formats && { adaptive_formats: formats },
});

// youtube, as each client sees it
let answers = {};
const asked = [];

Innertube.create = async (options = {}) => new Innertube({
    context: { client: { userAgent: "ua", visitorData: "visitor" } },
    player: options.retrieve_player ? { player_id: "abcd1234", signature_timestamp: 20779 } : undefined,
    http: { fetch: options.fetch },
});

Innertube.prototype.getBasicInfo = async function (id, { client }) {
    asked.push(client);
    const a = answers[client];
    if (a instanceof Error) throw a;
    // copies: the service sorts the formats
    return a && { ...a, streaming_data: a.streaming_data && { adaptive_formats: [...a.streaming_data.adaptive_formats] } };
}

// googlevideo: the links work, so the tv client isn't needed
const dispatcher = () => {
    const agent = new MockAgent();
    agent.disableNetConnect();
    agent.get(CDN)
        .intercept({ path: (p) => p.startsWith("/videoplayback"), method: "HEAD" })
        .reply(200, "")
        .persist();
    return agent;
}

const request = (codec, quality) => youtube({
    id: ID, codec, quality, container: "auto", dispatcher: dispatcher(),
});

const itags = (r) => r.urls.map(u => Number(new URL(u).searchParams.get("itag")));

test("vp9 without formats of its own falls back to h264, in the best quality asked for", async () => {
    resetInnertube();
    // the ios client: h264, av1 video, no vp9, no opus
    answers = { IOS: answer([...h264, av1Video]) };

    for (const [ quality, expected ] of [["1080", [137, 140]], ["720", [136, 140]], ["max", [137, 140]]]) {
        const r = await request("vp9", quality);
        assert.equal(r.type, "merge", quality);
        assert.deepEqual(itags(r), expected, quality);
        assert.equal(r.filenameAttributes.youtubeFormat, "h264");
        assert.equal(r.filenameAttributes.extension, "mp4");
    }
});

test("vp9 or av1 video without the audio for it isn't picked", async () => {
    resetInnertube();
    // vp9 and av1 video, but only mp4a audio: neither can be joined
    answers = { IOS: answer([...h264, vp9Video, av1Video]) };

    for (const codec of ["vp9", "av1"]) {
        const r = await request(codec, "1080");
        assert.deepEqual(itags(r), [137, 140], codec);
        assert.equal(r.filenameAttributes.youtubeFormat, "h264");
    }
});

test("vp9 is kept when it has both video and audio", async () => {
    resetInnertube();
    answers = { IOS: answer([...h264, vp9Video, opus]) };

    const r = await request("vp9", "max");
    assert.deepEqual(itags(r), [313, 251]);
    assert.equal(r.filenameAttributes.youtubeFormat, "vp9");
});

const sessionServer = () => http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ poToken: "p".repeat(180), contentBinding: "visitor-data" }));
    });
});

// last: the session tokens stay loaded for the rest of this file
test("a session client answer without formats (playerinterstitial) is fetched again without it", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const server = sessionServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const previous = env.ytSessionServer;
    env.ytSessionServer = `http://127.0.0.1:${server.address().port}/`;
    t.after(() => {
        env.ytSessionServer = previous;
        server.close();
    });
    await loadSession();
    resetInnertube();

    // the session client gets a PlayerInterstitial: playable, but no formats
    answers = {
        WEB_EMBEDDED: answer(undefined),
        IOS: answer([...h264, av1Video]),
    };

    asked.length = 0;
    let r = await request("vp9", "max");
    assert.deepEqual(asked, ["WEB_EMBEDDED", "IOS"]);
    assert.deepEqual(itags(r), [137, 140]);
    assert.equal(r.filenameAttributes.youtubeFormat, "h264");
    // an answer youtube gives, not a crash: nothing to log
    assert.equal(errors.mock.callCount(), 0);

    // an empty list of formats is the same
    answers.WEB_EMBEDDED = answer([]);
    asked.length = 0;
    r = await request("vp9", "2160");
    assert.deepEqual(asked, ["WEB_EMBEDDED", "IOS"]);
    assert.deepEqual(itags(r), [137, 140]);

    // youtube.js throwing for the session client is the same
    answers.WEB_EMBEDDED = new Error("This video is unavailable");
    asked.length = 0;
    r = await request("h264", "max");
    assert.deepEqual(asked, ["WEB_EMBEDDED", "IOS"]);
    assert.deepEqual(itags(r), [137, 140]);

    // and an answer the service doesn't expect, which makes it throw: with a log line
    answers.WEB_EMBEDDED = { basic_info: answer().basic_info };
    asked.length = 0;
    r = await request("h264", "max");
    assert.deepEqual(asked, ["WEB_EMBEDDED", "IOS"]);
    assert.deepEqual(itags(r), [137, 140]);
    assert.ok(errors.mock.calls.some(c => String(c.arguments[0]).startsWith("youtube: the session client failed for dQw4w9WgXcQ: TypeError")));
});
