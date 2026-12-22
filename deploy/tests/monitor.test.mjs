// runs monitor.sh with a fake docker, api and notifycenter, all local:
//
//   node --test deploy/tests/*.test.mjs
//
// needs bash and curl. nothing goes to the internet, and no key here is real.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const MONITOR = fileURLToPath(new URL("../monitor.sh", import.meta.url));

const FIRST = "jNQXAC9IVRw";
const SECOND = "dQw4w9WgXcQ";
const KEY = "sk_ExampleExampleExample1";

// docker compose, as far as monitor.sh uses it. what the check of each tunnel
// says comes from the files tunnels.out (its results) and tunnels.err (the
// api's log lines)
const DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_DIR/docker.log"
case "$*" in
    "compose config --services"|"compose ps --status running --services") printf 'api\\nwarp\\n' ;;
    "compose exec -T warp lightwarp test")
        for n in 1 2 3 4; do echo "$n 0.0.0.0:$((1079 + n)) up ok"; done ;;
    "compose exec -T warp lightwarp replace "*)
        cp "$FAKE_DIR/tunnels.fixed" "$FAKE_DIR/tunnels.out"; echo "replaced" ;;
    "compose exec -T api node src/util/youtube-tunnels.js "*)
        cat "$FAKE_DIR/tunnels.err" >&2; cat "$FAKE_DIR/tunnels.out" ;;
esac
`;

const listen = async (t, handler) => {
    const server = http.createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        handler(req, res, body);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return server.address().port;
}

const allTunnels = (result) => [1080, 1081, 1082, 1083].map(port => `warp:${port} ${result}\n`).join("");

// a notification as notifycenter gives it, the monitor's unless data says otherwise
const banner = (id, status, { title = "YouTube downloads don't work right now", data = { source: "fetchr-monitor", check: "youtube" } } = {}) =>
    ({ id, title, status, data });

const setup = async (t, env = {}) => {
    const dir = await mkdtemp(join(tmpdir(), "fetchr-monitor-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const state = join(dir, "state");

    // lightwarp's tunnels that got a new account
    const replaced = async () => (await readFile(join(dir, "docker.log"), "utf8"))
        .match(/(?<=lightwarp replace )\d+/g) ?? [];

    // youtube: the videos that can be downloaded now, or once a tunnel is replaced
    const youtube = { works: [FIRST, SECOND], fixable: false, asked: [] };

    const api = await listen(t, async (req, res, body) => {
        if (req.method === "GET" && req.url === "/") return res.end('{"fetchr":{}}');
        if (req.method === "GET") return res.end(Buffer.alloc(50_000));

        const id = JSON.parse(body).url.slice(-11);
        youtube.asked.push(id);
        const works = youtube.works.includes(id) || (youtube.fixable && (await replaced()).length > 0);
        res.end(JSON.stringify(works
            ? { status: "tunnel", url: "https://api.example/tunnel?id=1" }
            : { status: "error", error: { code: "error.api.fetch.fail" } }));
    });

    // notifycenter: its banners, and the requests that changed something
    const banners = [];
    const changes = [];
    const notifycenterDown = { now: false };
    let published = 0;
    const notifycenter = await listen(t, (req, res) => {
        assert.equal(req.headers.authorization, `Bearer ${KEY}`);
        if (req.method !== "GET") changes.push(`${req.method} ${req.url}`);

        if (notifycenterDown.now || (notifycenterDown.at && req.url.endsWith(notifycenterDown.at))) {
            res.statusCode = 503;
            return res.end("{}");
        }

        if (req.method === "POST" && req.url === "/v1/notifications") {
            banners.push(banner(`banner${++published}`, "active"));
            res.statusCode = 201;
            res.setHeader("location", `/v1/notifications/${banners.at(-1).id}`);
            return res.end(JSON.stringify(banners.at(-1)));
        }

        const { pathname, searchParams } = new URL(req.url, "http://localhost");
        if (req.method === "GET" && pathname === "/v1/notifications") {
            assert.equal(searchParams.get("status"), "all");
            const found = banners.filter(b => b.title.includes(searchParams.get("q")));
            const limit = Number(searchParams.get("limit"));
            return res.end(JSON.stringify({
                items: found.slice(0, limit),
                nextCursor: found.length > limit ? "more" : "",
            }));
        }

        const index = banners.findIndex(b => pathname === `/v1/notifications/${b.id}`);
        if (index < 0) {
            res.statusCode = 404;
            return res.end("{}");
        }
        if (req.method === "DELETE") {
            banners.splice(index, 1);
            res.statusCode = 204;
            return res.end();
        }
        res.end(JSON.stringify(banners[index]));
    });

    await mkdir(join(dir, "bin"));
    await mkdir(state);
    await writeFile(join(dir, "bin/docker"), DOCKER);
    await chmod(join(dir, "bin/docker"), 0o755);
    await writeFile(join(dir, ".env"), Object.entries({
        API_PORT: api,
        MONITOR_LANGUAGE: "en",
        NOTIFYCENTER_URL: `http://127.0.0.1:${notifycenter}`,
        NOTIFYCENTER_SECRET_KEY: KEY,
        ...env,
    }).map(([ key, value ]) => `${key}=${value}\n`).join(""));

    // what the check of each tunnel says
    const tunnels = async (out, err = "", fixed = allTunnels("ok 200000 bytes")) => {
        await writeFile(join(dir, "tunnels.out"), out);
        await writeFile(join(dir, "tunnels.err"), err);
        await writeFile(join(dir, "tunnels.fixed"), fixed);
    };
    await tunnels(allTunnels("fail fetch.fail"));

    // one check, long enough after the last one for another fix
    const run = async (...args) => {
        await rm(join(state, "fix-youtube"), { force: true });
        return new Promise((resolve, reject) => execFile("bash", [MONITOR, ...args], {
            env: {
                PATH: `${join(dir, "bin")}:${process.env.PATH}`,
                INSTALL_DIR: dir,
                STATE_DIR: state,
                FAKE_DIR: dir,
                DISK_LIMIT: "101",
            },
        }, (error, stdout, stderr) => error ? reject(error) : resolve(stdout + stderr)));
    };

    return {
        youtube, tunnels, run, changes, banners, replaced, notifycenterDown,
        good: () => { youtube.works = [FIRST, SECOND]; return run(); },
        bad: () => { youtube.works = []; return run(); },
        shown: () => banners.filter(b => b.status === "active").map(b => b.id),
        state: async (name) => (await readFile(join(state, name), "utf8")).trim(),
        has: (name) => existsSync(join(state, name)),
        // the banner was published or extended this many hours ago
        age: (hours) => {
            const then = new Date(Date.now() - hours * 3600_000);
            return utimes(join(state, "notice-youtube"), then, then);
        },
    };
}

const REASON = 'InnertubeError: Request to https://www.youtube.com/youtubei/v1/player failed with status code 400, info: {"error":{"code":400}}';
const line = (port, reason) => `youtube: couldn't get ${FIRST} with the IOS client through warp:${port}: ${reason}\n`;

// each has its own folder and servers, so they run at the same time
describe("monitor.sh", { concurrency: true }, () => {
    test("the banner is published by the second failed check in a row", async (t) => {
        const m = await setup(t);

        await m.good();
        await m.bad();
        assert.deepEqual(m.shown(), []);
        await m.good();
        await m.bad();
        assert.deepEqual(m.shown(), []);
        await m.bad();
        assert.deepEqual(m.shown(), ["banner1"]);
        await m.bad();
        assert.deepEqual(m.changes, ["POST /v1/notifications"]);
    });

    test("the banner is deleted only after 2 good checks in a row", async (t) => {
        const m = await setup(t);
        await m.bad();
        await m.bad();
        assert.deepEqual(m.shown(), ["banner1"]);

        // one good check isn't enough
        await m.good();
        assert.deepEqual(m.shown(), ["banner1"]);
        assert.equal(await m.state("youtube"), "ok");

        // and the next one has to be good as well
        await m.bad();
        await m.good();
        assert.deepEqual(m.shown(), ["banner1"]);

        const log = await m.good();
        assert.match(log, /notifycenter: the banner about youtube is deleted \(banner1\)/);
        // nothing stays in the panel
        assert.deepEqual(m.banners, []);
        assert.equal(m.has("notice-youtube"), false);
        assert.deepEqual(m.changes, ["POST /v1/notifications", "DELETE /v1/notifications/banner1"]);

        // nothing more to do
        await m.good();
        assert.equal(m.changes.length, 2);
    });

    test("while youtube comes and goes it's one banner, not one per outage", async (t) => {
        const m = await setup(t);
        for (let i = 0; i < 4; i++) {
            await m.bad();
            await m.bad();
            await m.good();
        }
        assert.deepEqual(m.changes, ["POST /v1/notifications"]);
        await m.good();
        assert.deepEqual(m.banners, []);
    });

    test("outages with longer breaks never leave more than one banner in notifycenter", async (t) => {
        const m = await setup(t);
        for (let i = 1; i <= 8; i++) {
            await m.bad();
            await m.bad();
            assert.deepEqual(m.banners.map(b => b.id), [`banner${i}`]);
            await m.good();
            await m.good();
            assert.deepEqual(m.banners, []);
        }
    });

    test("banners earlier versions archived are deleted once, other notifications stay", async (t) => {
        const m = await setup(t);
        const others = [
            banner("news", "active", { title: "YouTube downloads are faster now", data: null }),
            banner("old", "archived", { title: "YouTube downloads don't work right now", data: { source: "panel" } }),
            banner("hello", "archived", { title: "Hello", data: { source: "fetchr-monitor-2" } }),
        ];
        m.banners.push(others[0], banner("a1", "archived"), others[1], banner("a2", "expired"), others[2], banner("a3", "archived"));

        const log = await m.good();
        assert.deepEqual(m.banners, others);
        assert.deepEqual(m.changes, ["a1", "a2", "a3"].map(id => `DELETE /v1/notifications/${id}`));
        assert.equal(log.match(/the banner about youtube is deleted/g).length, 3);

        // only once: later ones aren't looked for without a banner of its own
        m.banners.push(banner("a4", "archived"));
        await m.good();
        assert.equal(m.changes.length, 3);
    });

    test("old banners aren't touched while youtube is down", async (t) => {
        const m = await setup(t);
        m.banners.push(banner("a1", "archived"));
        await m.bad();
        await m.bad();
        await m.good();
        assert.deepEqual(m.banners.map(b => b.id), ["a1", "banner1"]);
        await m.good();
        assert.deepEqual(m.banners, []);
    });

    test("more old banners than one page are deleted by the next checks", async (t) => {
        const m = await setup(t);
        for (let i = 0; i < 101; i++) m.banners.push(banner(`a${i}`, "archived"));
        await m.good();
        assert.equal(m.banners.length, 1);
        await m.good();
        assert.deepEqual(m.banners, []);
    });

    test("when notifycenter doesn't answer, deleting is tried again", async (t) => {
        const m = await setup(t);
        await m.bad();
        await m.bad();
        await m.good();
        m.notifycenterDown.now = true;
        assert.match(await m.good(), /DELETE \/v1\/notifications\/banner1 failed \(503\)/);
        assert.ok(m.has("notice-youtube"));

        m.notifycenterDown.now = false;
        await m.good();
        assert.deepEqual(m.banners, []);
        assert.equal(m.has("notice-youtube"), false);
    });

    test("old banners that couldn't be looked at are tried again too", async (t) => {
        const m = await setup(t);
        m.banners.push(banner("a1", "archived"), banner("a2", "archived"));
        m.notifycenterDown.at = "/a2";
        await m.good();
        assert.deepEqual(m.banners.map(b => b.id), ["a2"]);

        m.notifycenterDown.at = undefined;
        await m.good();
        assert.deepEqual(m.banners, []);
    });

    test("a banner deleted in the panel, or whose text was changed there, is no problem", async (t) => {
        const m = await setup(t);
        await m.bad();
        await m.bad();
        m.banners[0].title = "We're on it";
        await m.good();
        await m.good();
        assert.deepEqual(m.banners, []);

        await m.bad();
        await m.bad();
        m.banners.length = 0;
        await m.good();
        await m.good();
        assert.equal(m.has("notice-youtube"), false);

        // the next outage has a banner again
        await m.bad();
        await m.bad();
        assert.deepEqual(m.shown(), ["banner3"]);
    });

    test("a check that failed until a tunnel was replaced isn't a good one", async (t) => {
        const m = await setup(t);
        await m.bad();
        await m.bad();
        await m.good();

        // fails, then works through the tunnel's new ip
        m.youtube.fixable = true;
        await m.tunnels("warp:1080 ok 200000 bytes\nwarp:1081 blocked googlevideo 403\n");
        assert.match(await m.bad(), /alert: .*youtube had blocked the ip of warp's tunnel 2/);
        assert.deepEqual(await m.replaced(), ["2"]);
        assert.equal(await m.state("youtube"), "ok");
        assert.deepEqual(m.shown(), ["banner1"]);

        await m.good();
        assert.deepEqual(m.shown(), []);
    });

    test("a banner that's up is extended by a single failed check too", async (t) => {
        const m = await setup(t);
        await m.bad();
        await m.bad();
        await m.good();
        await m.age(4);
        await m.bad();
        assert.deepEqual(m.changes, ["POST /v1/notifications", "PATCH /v1/notifications/banner1"]);
    });

    test("one video that doesn't work isn't an outage", async (t) => {
        const m = await setup(t);
        m.youtube.works = [SECOND];

        for (let i = 0; i < 3; i++) {
            const log = await m.run();
            assert.match(log, new RegExp(`youtube: \\S+${FIRST} failed \\(error\\.api\\.fetch\\.fail\\), but \\S+${SECOND} works`));
            assert.doesNotMatch(log, /alert:/);
            assert.equal(await m.state("youtube"), "ok");
        }
        assert.deepEqual(m.youtube.asked, [FIRST, SECOND, FIRST, SECOND, FIRST, SECOND]);
        assert.deepEqual(m.changes, []);
        assert.deepEqual(await m.replaced(), []);
    });

    test("the second video is only asked for when the first one fails", async (t) => {
        const m = await setup(t);
        await m.good();
        assert.deepEqual(m.youtube.asked, [FIRST]);

        // and it's another one than MONITOR_YOUTUBE_URL
        const other = await setup(t, { MONITOR_YOUTUBE_URL: `https://youtu.be/${SECOND}` });
        await other.bad();
        assert.deepEqual(other.youtube.asked, [SECOND, FIRST]);
    });

    test("a blocked tunnel is still replaced when the second video works", async (t) => {
        const m = await setup(t);
        m.youtube.works = [SECOND];
        await m.tunnels("warp:1080 ok 200000 bytes\nwarp:1081 ok 200000 bytes\nwarp:1082 blocked googlevideo 403\nwarp:1083 ok 200000 bytes\n");

        await m.run();
        assert.deepEqual(await m.replaced(), ["3"]);
        assert.equal(await m.state("youtube"), "ok");
    });

    test("the same error on every tunnel is logged once, with the api's reason", async (t) => {
        const m = await setup(t);
        await m.tunnels(
            allTunnels("fail fetch.fail"),
            "(node:12) some warning\n" + [1080, 1081, 1082, 1083].map(port => line(port, REASON)).join("")
        );

        const log = await m.bad();
        assert.match(log, /no tunnel's ip is blocked, a new ip wouldn't help \(warp:1080 fail fetch\.fail; /);
        assert.ok(log.includes(
            `youtube: every tunnel fails with the same error: fetch.fail (couldn't get ${FIRST} with the IOS client: ${REASON})\n`
        ), log);
        assert.equal(log.split(REASON).length, 2);
        assert.doesNotMatch(log, /some warning/);
        assert.equal(m.has("tunnels.log"), false);

        // --report shows it too, and changes nothing
        const report = await m.run("--report");
        assert.ok(report.includes(REASON), report);
        assert.deepEqual(m.changes, []);
    });

    test("an api without those log lines: only the error", async (t) => {
        const m = await setup(t);
        assert.match(await m.bad(), /youtube: every tunnel fails with the same error: fetch\.fail\n/);
    });

    test("different answers are logged for each tunnel", async (t) => {
        const m = await setup(t);
        await m.tunnels(
            "warp:1080 ok 200000 bytes\nwarp:1081 fail fetch.fail\nwarp:1082 ok 200000 bytes\nwarp:1083 fail googlevideo 503\n",
            line(1081, REASON)
        );

        const log = await m.bad();
        assert.doesNotMatch(log, /every tunnel/);
        assert.ok(log.includes(line(1081, REASON)), log);
    });
});
