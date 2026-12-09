// several proxies for one service (e.g. warp tunnels from lightwarp, each
// with its own ip): one of them per request, the next one when youtube
// blocks its ip, and a new account from lightwarp for a blocked tunnel.
// everything runs on 127.0.0.1, nothing goes to the internet.

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
import { fetch, setGlobalDispatcher, getGlobalDispatcher } from "undici";
import { Innertube } from "youtubei.js";

import { env } from "../src/config.js";
import {
    DIRECT,
    withService,
    currentProxy,
    parseProxyList,
    parseServiceProxies,
    buildGlobalDispatcher,
    pickProxy,
    retryBlocked,
    blockProxy,
    isBlocked,
    onBlockedProxy,
    hasProxyFor,
    proxyName,
    resetProxyState,
    BLOCKED_FOR,
} from "../src/misc/proxy.js";
import * as Lightwarp from "../src/misc/lightwarp.js";
import match from "../src/processing/match.js";
import { askYtdlp } from "../src/processing/services/ytdlp.js";
import { resetInnertube } from "../src/processing/services/youtube.js";
import { checkTunnel } from "../src/processing/helpers/youtube-tunnels.js";
import { verifyStream, getInternalTunnelFromURL } from "../src/stream/manage.js";

for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"]) {
    delete process.env[key];
}

const listen = (server) => new Promise(resolve => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
});

// a socks5 proxy (no authentication) that remembers every destination
const socksServer = () => {
    const destinations = [];
    const server = net.createServer(client => {
        client.on("error", () => {});
        client.once("data", () => {
            client.write(Buffer.from([5, 0]));
            client.once("data", (request) => {
                const type = request[3];
                let host, offset;
                if (type === 1) {
                    host = [...request.subarray(4, 8)].join(".");
                    offset = 8;
                } else {
                    host = request.subarray(5, 5 + request[4]).toString();
                    offset = 5 + request[4];
                }
                const port = request.readUInt16BE(offset);
                destinations.push(`${host}:${port}`);

                const upstream = net.connect(port, host, () => {
                    client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
                    client.pipe(upstream).pipe(client);
                });
                upstream.on("error", () => client.destroy());
            });
        });
    });
    return { server, destinations };
}

// two tunnels, like warp:1080 and warp:1081
const tunnelA = socksServer();
const tunnelB = socksServer();
// googlevideo: it refuses the links under /refused/ (403), like the links
// of a tunnel whose ip it blocks
const files = http.createServer((req, res) => {
    if (req.url.startsWith("/refused/")) {
        res.statusCode = 403;
        return res.end();
    }
    res.end(`file ${req.url}`);
});

let A, B, filesPort, dispatcher;
const previousDispatcher = getGlobalDispatcher();

before(async () => {
    A = `socks5://127.0.0.1:${await listen(tunnelA.server)}`;
    B = `socks5://127.0.0.1:${await listen(tunnelB.server)}`;
    filesPort = await listen(files);

    dispatcher = buildGlobalDispatcher({
        serviceProxies: `youtube=${A}|${B}, tiktok=direct`,
        knownServices: new Set(["youtube", "tiktok", "vimeo", "generic"]),
    });
    setGlobalDispatcher(dispatcher);
});

after(async () => {
    setGlobalDispatcher(previousDispatcher);
    await dispatcher.close();
    for (const server of [tunnelA.server, tunnelB.server, files]) {
        server.closeAllConnections?.();
        server.close();
    }
});

beforeEach(() => resetProxyState());

const get = async (path) => (await fetch(`http://127.0.0.1:${filesPort}${path}`)).text();

test("several proxies of a service are parsed", () => {
    const known = new Set(["youtube", "tiktok", "instagram"]);

    assert.deepEqual(parseProxyList("socks5://warp:1080|socks5://warp:1081||socks5://warp:1080"),
        ["socks5://warp:1080", "socks5://warp:1081"]);
    assert.deepEqual(parseProxyList(undefined), []);

    const parsed = parseServiceProxies(
        "youtube=socks5://warp:1080|socks5://warp:1081|socks5://warp:1082|socks5://warp:1083,"
        + "instagram=http://u:p@proxy:8080, tiktok=direct",
        known,
    );
    assert.deepEqual([...parsed], [
        ["youtube", "socks5://warp:1080|socks5://warp:1081|socks5://warp:1082|socks5://warp:1083"],
        ["instagram", "http://u:p@proxy:8080"],
        ["tiktok", DIRECT],
    ]);

    // the same proxy twice is used once
    assert.equal(parseServiceProxies("youtube=socks5://a:1|socks5://a:1", known).get("youtube"), "socks5://a:1");

    for (const value of [
        "youtube=|",
        "youtube=socks5://warp:1080|direct",
        "youtube=socks5://warp:1080|ftp://warp",
        "youtube=socks5://warp:1080|not-a-url",
    ]) {
        assert.throws(() => parseServiceProxies(value, known), value);
    }

    assert.equal(proxyName("socks5://user:secret@warp:1081"), "warp:1081");
});

test("a request uses one of the service's proxies, in turns", async () => {
    assert.equal(hasProxyFor("youtube"), true);
    assert.equal(hasProxyFor("tiktok"), false);

    const picked = [1, 2, 3, 4].map(() => withService("youtube", currentProxy));
    assert.deepEqual(picked, [A, B, A, B]);

    // services without proxies of their own, or going directly, have none
    assert.equal(withService("vimeo", currentProxy), undefined);
    assert.equal(withService("tiktok", currentProxy), undefined);
    // a tunnel's files keep their request's proxy
    assert.equal(withService("youtube-subtitles", currentProxy, B), B);
    assert.equal(withService("generic-youtube", currentProxy, B), B);
});

test("all connections of a request go through its proxy", async () => {
    const a = tunnelA.destinations.length, b = tunnelB.destinations.length;

    assert.equal(await withService("youtube", async () => {
        await get("/1");
        await get("/2");
        return get("/3");
    }, B), "file /3");
    assert.equal(tunnelA.destinations.length, a);
    assert.ok(tunnelB.destinations.length > b);

    // a proxy that isn't one of the service's anymore (SERVICE_PROXIES
    // changed): the service's first
    const before = tunnelA.destinations.length;
    await withService("youtube", () => get("/old"), "socks5://127.0.0.1:1");
    assert.ok(tunnelA.destinations.length > before);
});

test("a blocked proxy is used last, for a while", (t) => {
    blockProxy(A, "youtube");
    assert.ok(isBlocked(A));
    assert.deepEqual([1, 2, 3].map(() => pickProxy("youtube")), [B, B, B]);

    // when all are blocked, all are used
    blockProxy(B, "youtube");
    assert.deepEqual(new Set([1, 2].map(() => pickProxy("youtube"))), new Set([A, B]));

    // none left
    assert.equal(pickProxy("youtube", new Set([A, B])), undefined);
    assert.equal(pickProxy("youtube", new Set([A])), B);

    // and it's forgotten after a while
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + BLOCKED_FOR + 1 });
    assert.equal(isBlocked(A), false);
    assert.equal(isBlocked(B), false);
});

test("a request is tried again through the next proxy when its ip is blocked", async () => {
    const blockedNow = [];
    const stop = onBlockedProxy((proxy, service) => blockedNow.push([proxy, service]));

    try {
        const answers = [];
        const lookup = async () => {
            const proxy = currentProxy();
            answers.push(proxy);
            return proxy === A ? { error: "youtube.login" } : { urls: "x" };
        }
        const blockedAnswer = r => r.error === "youtube.login";

        const result = await withService("youtube", async () => {
            const r = await retryBlocked(lookup, blockedAnswer);
            // the proxy that worked is the request's from now on (its tunnels)
            return { r, proxy: currentProxy() };
        }, A);

        assert.deepEqual(result, { r: { urls: "x" }, proxy: B });
        assert.deepEqual(answers, [A, B]);
        assert.deepEqual(blockedNow, [[A, "youtube"]]);

        // the next request starts with the one that works
        answers.length = 0;
        await withService("youtube", () => retryBlocked(lookup, blockedAnswer));
        assert.deepEqual(answers, [B]);

        // when every proxy is blocked, each is tried once and the last answer is returned
        const everyIp = async () => (answers.push(currentProxy()), { error: "youtube.login" });
        answers.length = 0;
        assert.deepEqual(await withService("youtube", () => retryBlocked(everyIp, blockedAnswer), B), { error: "youtube.login" });
        assert.deepEqual(answers, [B, A]);

        // other errors aren't the proxy's fault
        answers.length = 0;
        const unavailable = async () => (answers.push(currentProxy()), { error: "content.video.unavailable" });
        await withService("youtube", () => retryBlocked(unavailable, blockedAnswer), A);
        assert.deepEqual(answers, [A]);

        // without proxies of its own, a request runs once
        answers.length = 0;
        await withService("vimeo", () => retryBlocked(everyIp, blockedAnswer));
        await retryBlocked(everyIp, blockedAnswer);
        assert.deepEqual(answers, [undefined, undefined]);
    } finally {
        stop();
    }
});

// youtube, as each tunnel sees it: the ips of these have to pass the bot check
const ID = "dQw4w9WgXcQ";
const asked = [];
let botCheck = new Set();
// tunnels whose links googlevideo refuses
let refusing = new Set();

Innertube.create = async (options = {}) => new Innertube({
    context: { client: { userAgent: "ua", visitorData: "visitor" } },
    http: { fetch: options.fetch },
});

Innertube.prototype.getBasicInfo = async function () {
    asked.push(currentProxy());
    if (botCheck.has(currentProxy())) {
        return { playability_status: { status: "LOGIN_REQUIRED", reason: "Sign in to confirm you're not a bot" } };
    }

    const format = (itag, mime, extra = {}) => ({
        itag, mime_type: mime, content_length: "1000", bitrate: 1000,
        has_video: mime.startsWith("video"), has_audio: mime.startsWith("audio"),
        url: `http://127.0.0.1:${filesPort}${refusing.has(currentProxy()) ? "/refused" : ""}/videoplayback?itag=${itag}`,
        ...extra,
    });

    return {
        playability_status: { status: "OK" },
        basic_info: { id: ID, title: "a video", author: "someone", duration: 212, is_live: false },
        streaming_data: { adaptive_formats: [
            format(137, 'video/mp4; codecs="avc1.640028"', { width: 1920, height: 1080 }),
            format(140, 'audio/mp4; codecs="mp4a.40.2"'),
        ] },
    };
}

const youtubeRequest = () => match({
    host: "youtube",
    patternMatch: { id: ID },
    params: {
        url: new URL(`https://www.youtube.com/watch?v=${ID}`),
        videoQuality: "1080", youtubeVideoCodec: "h264", youtubeVideoContainer: "auto",
        downloadMode: "auto", filenameStyle: "basic", audioFormat: "mp3", localProcessing: "disabled",
    },
    authType: "none",
});

const params = (link) => Object.fromEntries(new URL(link).searchParams);

test("youtube's bot check: the next tunnel, and its files go through it too", async (t) => {
    t.mock.method(console, "error", () => {});
    resetInnertube();
    botCheck = new Set([A]);
    asked.length = 0;
    const a = tunnelA.destinations.length;

    const response = await withService("youtube", youtubeRequest, A);
    assert.deepEqual(asked, [A, B]);
    assert.equal(response.body.status, "tunnel", JSON.stringify(response.body));

    // the file was checked through tunnel B, not A
    assert.equal(tunnelA.destinations.length, a);
    assert.ok(tunnelB.destinations.includes(`127.0.0.1:${filesPort}`));

    // and the tunnel keeps it: the download goes through B as well
    await new Promise(r => setImmediate(r));
    const q = params(response.body.url);
    const stream = await verifyStream(q.id, q.sig, q.exp, q.sec, q.iv);
    assert.equal(stream.proxy, B);
    for (const url of stream.urls) {
        assert.equal(getInternalTunnelFromURL(url).proxy, B);
    }

    // tunnel A is blocked now, so the next request doesn't ask it first
    asked.length = 0;
    await withService("youtube", youtubeRequest);
    assert.deepEqual(asked, [B]);
});

test("when every tunnel is blocked, youtube's error is shown", async (t) => {
    t.mock.method(console, "error", () => {});
    resetInnertube();
    botCheck = new Set([A, B]);
    asked.length = 0;

    const response = await withService("youtube", youtubeRequest, B);
    assert.deepEqual(asked, [B, A]);
    assert.equal(response.body.status, "error");
    assert.equal(response.body.error.code, "error.api.youtube.login");
});

test("a link googlevideo refuses is never handed out", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    resetInnertube();
    botCheck = new Set();
    refusing = new Set([A]);
    t.after(() => { refusing = new Set(); });

    // without the tv client's links (no player here) it's an error, not a
    // tunnel to a file that would come out empty
    const response = await withService("youtube", youtubeRequest, A);
    assert.equal(response.body.status, "error", JSON.stringify(response.body));
    assert.equal(response.body.error.code, "error.api.fetch.fail");
    assert.ok(!JSON.stringify(response.body).includes("/refused/"));
    assert.ok(errors.mock.calls.some(c => /tv client/.test(String(c.arguments[0]))));
});

test("each tunnel is checked on its own: info and the start of the file through it", async (t) => {
    t.mock.method(console, "error", () => {});
    resetInnertube();
    t.after(() => {
        botCheck = new Set();
        refusing = new Set();
    });

    // youtube's bot check on A
    botCheck = new Set([A]);
    asked.length = 0;
    assert.deepEqual(await checkTunnel(A, ID), ["blocked", "youtube.login"]);
    assert.deepEqual(asked, [A], "only through the tunnel that's checked");

    // the file comes through B
    botCheck = new Set();
    asked.length = 0;
    const b = tunnelB.destinations.length;
    const [status, details] = await checkTunnel(B, ID, { minBytes: 1 });
    assert.equal(status, "ok", details);
    assert.match(details, /^\d+ bytes$/);
    assert.deepEqual(asked, [B]);
    assert.ok(tunnelB.destinations.slice(b).includes(`127.0.0.1:${filesPort}`));

    // too little of the file isn't working, but a new ip wouldn't fix it
    assert.equal((await checkTunnel(B, ID))[0], "fail");

    // checking doesn't block a tunnel or ask lightwarp: monitor.sh decides
    assert.equal(isBlocked(A), false);
    assert.equal(isBlocked(B), false);
});

test("yt-dlp gets the request's proxy", async (t) => {
    const bodies = [];
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", chunk => body += chunk);
        req.on("end", () => {
            bodies.push(JSON.parse(body));
            res.end(JSON.stringify({ ok: false, error: "unsupported" }));
        });
    });
    const port = await listen(server);
    const previous = env.ytdlpURL;
    env.ytdlpURL = `http://127.0.0.1:${port}/`;
    t.after(() => {
        env.ytdlpURL = previous;
        server.close();
    });

    await withService("youtube", () => askYtdlp("https://youtu.be/x", "youtube"), B);
    await withService("vimeo", () => askYtdlp("https://vimeo.com/1", "vimeo"));
    await withService("generic", () => askYtdlp("https://example.com/v", "generic"));

    assert.deepEqual(bodies, [
        { url: "https://youtu.be/x", service: "youtube", proxy: B },
        { url: "https://vimeo.com/1", service: "vimeo" },
        { url: "https://example.com/v", service: "generic" },
    ]);
});

// lightwarp's api, as far as fetchr uses it
const fakeLightwarp = async (t, { token = "secret" } = {}) => {
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        res.setHeader("content-type", "application/json");

        if (req.headers.authorization !== `Bearer ${token}`) {
            res.statusCode = 401;
            return res.end("unauthorized");
        }
        if (req.method === "GET" && req.url === "/api/status") {
            return res.end(JSON.stringify({ slots: [1, 2, 3, 4].map(index => ({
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

    const port = await listen(server);
    const previous = [env.lightwarpURL, env.lightwarpToken];
    env.lightwarpURL = `http://127.0.0.1:${port}/`;
    env.lightwarpToken = token;
    Lightwarp.resetLightwarp();

    t.after(() => {
        [env.lightwarpURL, env.lightwarpToken] = previous;
        server.close();
    });
    return requests;
}

test("lightwarp gives a blocked tunnel a new account", async (t) => {
    const logs = t.mock.method(console, "log", () => {});
    const requests = await fakeLightwarp(t);

    // warp:1081 is tunnel 2
    blockProxy("socks5://127.0.0.1:1081", "youtube");
    assert.equal(await Lightwarp.replaceTunnel("socks5://127.0.0.1:1081"), true);
    assert.deepEqual(requests, ["GET /api/status", "POST /api/slots/2/replace"]);
    assert.equal(isBlocked("socks5://127.0.0.1:1081"), false);
    assert.equal(logs.mock.calls[0].arguments[0], "lightwarp: tunnel 2 (127.0.0.1:1081) got a new warp account");

    // not again right away
    assert.equal(await Lightwarp.replaceTunnel("socks5://127.0.0.1:1081"), false);
    assert.equal(requests.length, 2);

    // only lightwarp's own tunnels
    assert.equal(await Lightwarp.replaceTunnel("socks5://10.0.0.5:1080"), false);
    assert.equal(requests.length, 2);
});

test("a blocked tunnel is replaced by itself, once lightwarp is set up", async (t) => {
    t.mock.method(console, "log", () => {});
    t.mock.method(console, "error", () => {});
    const requests = await fakeLightwarp(t);
    const stop = Lightwarp.setup();
    t.after(stop);

    await withService("youtube", () => retryBlocked(
        async () => ({ error: currentProxy() === "socks5://127.0.0.1:1080" ? "youtube.login" : undefined }),
        r => r.error === "youtube.login",
    ), "socks5://127.0.0.1:1080");

    // the listener doesn't wait for lightwarp
    for (let i = 0; i < 50 && requests.length < 2; i++) await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(requests, ["GET /api/status", "POST /api/slots/1/replace"]);
});

test("lightwarp is never asked without a token", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const requests = await fakeLightwarp(t);

    env.lightwarpToken = "";
    assert.equal(Lightwarp.enabled(), false);
    assert.equal(await Lightwarp.replaceTunnel("socks5://127.0.0.1:1080"), false);
    assert.equal(requests.length, 0);

    const stop = Lightwarp.setup();
    stop();
    assert.match(String(errors.mock.calls[0].arguments[0]), /without LIGHTWARP_API_TOKEN/);

    // a wrong token: lightwarp refuses, and that's logged
    env.lightwarpToken = "wrong";
    assert.equal(await Lightwarp.replaceTunnel("socks5://127.0.0.1:1080"), false);
    assert.deepEqual(requests, ["GET /api/status"]);
    assert.match(String(errors.mock.calls.at(-1).arguments[0]), /couldn't get a new account for 127\.0\.0\.1:1080/);
});
