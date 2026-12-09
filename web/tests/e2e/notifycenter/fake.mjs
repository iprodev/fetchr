// a fake notifycenter for the end-to-end tests, as strict as the real one:
// every request body is checked against notifycenter's own openapi.json
// (a copy of v1.9's, MIT licensed, github.com/iprodev/NotifyCenter), and an
// unknown field anywhere is a 400 bad_json, like the real server's strict
// json decoding. the checks the real handlers make on top of the schema
// (user ids, event types and names, paths, the public key) are here too.
//
// tests control it through /__test/* and read what fetchr sent from log.

import http from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
import { ECDH, createHash, generateKeyPairSync } from "node:crypto";

const spec = JSON.parse(readFileSync(new URL("./openapi.json", import.meta.url), "utf8"));

const ALLOW_HEADERS = "Content-Type, X-App-Key, X-User-Hash, If-None-Match, Last-Event-ID";
const EVENT_TYPES = ["seen", "read", "click", "dismiss", "unread"];
const EVENT_NAME = /^[\p{L}\p{N}_.\- :]{1,80}$/u;

// the push services notifycenter sends to (internal/push/webpush.go)
const PUSH_HOSTS = ["fcm.googleapis.com", "jmt17.google.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

// what the real server's Subscription.Validate checks
const subscriptionProblem = (sub) => {
    let url;
    try {
        url = new URL(sub.endpoint);
    } catch {
        return "endpoint is not a URL";
    }
    const host = url.hostname.toLowerCase();
    if (!PUSH_HOSTS.some(h => host === h || host.endsWith("." + h))) {
        return `endpoint host ${host} is not a known push service`;
    }
    if (url.protocol !== "https:") return "endpoint must use https";
    try {
        ECDH.convertKey(Buffer.from(sub.keys.p256dh, "base64url"), "prime256v1");
    } catch {
        return "keys.p256dh is not a P-256 public key";
    }
    if (Buffer.from(sub.keys.auth, "base64url").length !== 16) return "keys.auth must be 16 bytes of base64url";
    return null;
};

// --- a json schema check for the parts of openapi.json that are used

const pointer = (ref) =>
    ref.replace(/^#\//, "").split("/").reduce((node, key) => node[key], spec);

const typeOf = (value) => {
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
    return typeof value;
};

const typeMatches = (wanted, actual) =>
    wanted === actual || (wanted === "number" && actual === "integer");

// returns [code, message] for the first problem, or null
export const check = (schema, value, at = "") => {
    if (schema.$ref) return check(pointer(schema.$ref), value, at);

    if (schema.type) {
        const types = [].concat(schema.type);
        const actual = typeOf(value);
        if (!types.some(t => typeMatches(t, actual))) {
            return ["bad_json", `field "${at || "body"}" must be a ${types.join(" or ")}`];
        }
    }
    if (schema.enum && !schema.enum.includes(value)) {
        return ["bad_json", `field "${at}" must be one of ${schema.enum.join(", ")}`];
    }

    if (typeof value === "string") {
        if (schema.maxLength !== undefined && [...value].length > schema.maxLength) {
            return ["bad_json", `field "${at}" is longer than ${schema.maxLength}`];
        }
        if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) {
            return ["bad_json", `field "${at}" doesn't match ${schema.pattern}`];
        }
        if (schema.format === "uri") {
            try {
                new URL(value);
            } catch {
                return ["bad_json", `field "${at}" must be a url`];
            }
        }
    }

    if (typeof value === "number") {
        if (schema.minimum !== undefined && value < schema.minimum) return ["bad_json", `field "${at}" is too small`];
        if (schema.maximum !== undefined && value > schema.maximum) return ["bad_json", `field "${at}" is too big`];
    }

    if (Array.isArray(value)) {
        if (schema.minItems !== undefined && value.length < schema.minItems) return ["bad_json", `"${at}" needs ${schema.minItems}+ items`];
        if (schema.maxItems !== undefined && value.length > schema.maxItems) return ["bad_json", `"${at}" has too many items`];
        if (schema.items) {
            for (let i = 0; i < value.length; i++) {
                const problem = check(schema.items, value[i], `${at}[${i}]`);
                if (problem) return problem;
            }
        }
    }

    if (typeOf(value) === "object") {
        const properties = schema.properties ?? {};
        for (const key of Object.keys(value)) {
            if (key in properties) {
                const problem = check(properties[key], value[key], at ? `${at}.${key}` : key);
                if (problem) return problem;
            } else if (schema.additionalProperties === false) {
                // what the real server says (encoding/json's DisallowUnknownFields)
                return ["bad_json", `unknown field "${key}"`];
            }
        }
        for (const key of schema.required ?? []) {
            if (!(key in value)) return ["bad_json", `field "${at ? at + "." : ""}${key}" is required`];
        }
    }

    return null;
};

const bodySchema = (path, method) =>
    spec.paths[path][method].requestBody.content["application/json"].schema;

const validUserId = (user) =>
    typeof user === "string" && user.trim() !== "" && [...user].length <= 128 && !/[,\p{Cc}]/u.test(user);

// --- the server

const base64url = (buffer) => Buffer.from(buffer).toString("base64url");

export const startFakeNotifyCenter = async ({ key }) => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const vapidKey = base64url(publicKey.export({ format: "der", type: "spki" }).subarray(-65));

    const fake = {
        key,
        vapidKey,
        items: [],
        analytics: false,
        webPush: true,
        log: [],
        states: new Map(),
        streams: new Set(),
        server: null,
        url: "",

        requests(path) {
            return this.log.filter(entry => entry.path === path);
        },
        errors() {
            return this.log.filter(entry => entry.status >= 400);
        },
        publish(type = "changed") {
            for (const stream of this.streams) {
                stream.res.write(`event: ${type}\ndata: {"type":"${type}"}\n\n`);
            }
        },
        reset() {
            this.items = [];
            this.analytics = false;
            this.webPush = true;
            this.log = [];
            this.states.clear();
        },
        stop() {
            for (const stream of this.streams) stream.res.destroy();
            return new Promise(resolve => this.server.close(resolve));
        },
    };

    const stateOf = (user, id) => {
        const k = `${user}|${id}`;
        if (!fake.states.has(k)) fake.states.set(k, { seen: false, read: false, clicked: false, dismissed: false });
        return fake.states.get(k);
    };

    const send = (res, status, body, headers = {}) => {
        res.writeHead(status, {
            ...(body === undefined ? {} : { "Content-Type": "application/json; charset=utf-8" }),
            ...headers,
        });
        res.end(body === undefined ? undefined : JSON.stringify(body));
    };

    const fail = (res, entry, status, code, message) => {
        entry.status = status;
        entry.error = `${code}: ${message}`;
        send(res, status, { error: { code, message } });
    };

    const readBody = (req) => new Promise((resolve, reject) => {
        const chunks = [];
        req.on("data", c => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", reject);
    });

    const handle = async (req, res) => {
        const url = new URL(req.url, "http://fake");
        const path = url.pathname;
        const origin = req.headers.origin;

        res.setHeader("Vary", "Origin");
        if (origin) {
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("Access-Control-Expose-Headers", "ETag, Retry-After");
        }

        if (req.method === "OPTIONS") {
            res.writeHead(204, {
                "Access-Control-Allow-Origin": origin ?? "*",
                "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                "Access-Control-Allow-Headers": ALLOW_HEADERS,
                "Access-Control-Max-Age": "86400",
            });
            return res.end();
        }

        // pictures for notifications: one with cors, one without
        if (path === "/__test/image.png" || path === "/__test/no-cors.png") {
            const png = Buffer.from(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
                "base64"
            );
            const headers = { "Content-Type": "image/png" };
            if (path === "/__test/no-cors.png") {
                delete headers["Access-Control-Allow-Origin"];
                res.removeHeader("Access-Control-Allow-Origin");
            }
            res.writeHead(200, headers);
            return res.end(png);
        }

        const raw = req.method === "POST" ? await readBody(req) : "";
        const entry = {
            method: req.method,
            path,
            query: Object.fromEntries(url.searchParams),
            headers: { ...req.headers },
            raw,
            body: undefined,
            status: 0,
            at: Date.now(),
        };
        fake.log.push(entry);
        // NC_E2E_RECORD=file: every request, to send to a real notifycenter
        // later and see it take them too
        if (process.env.NC_E2E_RECORD) {
            appendFileSync(process.env.NC_E2E_RECORD, JSON.stringify({ method: entry.method, path, query: entry.query, raw }) + "\n");
        }

        let body;
        if (req.method === "POST") {
            try {
                body = JSON.parse(raw);
                entry.body = body;
            } catch {
                return fail(res, entry, 400, "bad_json", "the body is not valid JSON");
            }
        }

        // /v1/push/opened is the only client endpoint without the key
        if (path === "/v1/push/opened" && req.method === "POST") {
            const problem = check(bodySchema(path, "post"), body);
            if (problem) return fail(res, entry, 400, ...problem);
            if (!/^[A-Za-z0-9._-]{8,}$/.test(body.delivery)) {
                return fail(res, entry, 400, "invalid_delivery", "delivery must be the delivery token of a push message.");
            }
            entry.status = 204;
            return send(res, 204);
        }

        const appKey = req.headers["x-app-key"] || url.searchParams.get("key") || "";
        if (!appKey.startsWith("pk_")) {
            return fail(res, entry, 401, "missing_key", "Send the app's public key in the X-App-Key header or the key query parameter.");
        }
        if (appKey !== fake.key) {
            return fail(res, entry, 401, "invalid_key", "This public key does not belong to any app.");
        }

        const route = `${req.method} ${path}`;

        if (route === "GET /v1/inbox") {
            const user = url.searchParams.get("user");
            if (!validUserId(user)) return fail(res, entry, 400, "invalid_query", "user is required");

            const items = fake.items.map(item => ({ ...item, state: { ...stateOf(user, item.id) } }));
            for (const item of items) {
                const problem = check({ $ref: "#/components/schemas/InboxItem" }, item);
                if (problem) throw new Error(`fake inbox item ${item.id} doesn't match the spec: ${problem[1]}`);
            }

            const answer = {
                items,
                unread: items.filter(i => !i.state.read).length,
                pollAfter: 60,
                ...(fake.analytics ? { analytics: true } : {}),
            };
            const json = JSON.stringify(answer);
            const etag = `W/"${createHash("sha256").update(json).digest("hex").slice(0, 16)}"`;
            if (req.headers["if-none-match"] === etag) {
                entry.status = 304;
                res.writeHead(304, { ETag: etag });
                return res.end();
            }
            entry.status = 200;
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ETag: etag, "Cache-Control": "no-store" });
            return res.end(json);
        }

        if (route === "POST /v1/inbox/events") {
            const problem = check(bodySchema(path, "post"), body);
            if (problem) return fail(res, entry, 400, ...problem);
            if (!validUserId(body.user)) return fail(res, entry, 400, "invalid_user", "user is required and must not contain commas.");

            const events = [...(body.events ?? [])];
            if (body.id || body.type) events.push({ id: body.id, type: body.type });
            if (!events.length) return fail(res, entry, 400, "no_events", "Send at least one event.");
            if (events.length > 100) return fail(res, entry, 400, "too_many_events", "Send at most 100 events at a time.");
            for (const [i, ev] of events.entries()) {
                if (!EVENT_TYPES.includes(ev.type) || !ev.id || ev.id.length > 64) {
                    return fail(res, entry, 400, "invalid_event", `events[${i}] needs an id and a type of seen, read, click, dismiss or unread.`);
                }
            }

            for (const ev of events) {
                const s = stateOf(body.user, ev.id);
                if (ev.type === "seen") s.seen = true;
                if (ev.type === "read") s.read = true;
                if (ev.type === "unread") s.read = false;
                if (ev.type === "click") s.clicked = s.read = s.seen = true;
                if (ev.type === "dismiss") s.dismissed = true;
            }
            for (const stream of fake.streams) {
                if (stream.user === body.user) stream.res.write(`event: state\ndata: {"type":"state"}\n\n`);
            }
            entry.status = 200;
            return send(res, 200, { applied: events.length });
        }

        if (route === "GET /v1/stream") {
            const user = url.searchParams.get("user");
            if (!validUserId(user)) return fail(res, entry, 400, "invalid_user", "user is required and must not contain commas.");

            entry.status = 200;
            res.writeHead(200, {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
            });
            res.write("retry: 5000\nevent: ready\ndata: {\"pollAfter\":60}\n\n");

            const stream = { user, res };
            fake.streams.add(stream);
            req.on("close", () => fake.streams.delete(stream));
            return;
        }

        if (route === "GET /v1/push/config") {
            entry.status = 200;
            return send(res, 200, {
                webPush: { enabled: fake.webPush, publicKey: fake.webPush ? fake.vapidKey : "" },
                fcm: { enabled: false },
                telegram: { enabled: false },
            });
        }

        if (route === "POST /v1/push/subscriptions") {
            const problem = check(bodySchema(path, "post"), body);
            if (problem) return fail(res, entry, 400, ...problem);
            if (!validUserId(body.user)) return fail(res, entry, 400, "invalid_query", "user is required");
            if (body.type === "webpush") {
                const sub = body.subscription;
                if (!sub) return fail(res, entry, 400, "invalid_subscription", "Send the browser's PushSubscription as subscription.");
                const problem = subscriptionProblem(sub);
                if (problem) return fail(res, entry, 400, "invalid_subscription", problem);
            }
            for (const tag of body.tags ?? []) {
                if (!validUserId(tag) || /\s/.test(tag) || [...tag].length > 40) {
                    return fail(res, entry, 400, "invalid_query", `bad tag ${tag}`);
                }
            }
            entry.status = 201;
            return send(res, 201, { id: "ps_" + createHash("sha256").update(body.subscription?.endpoint ?? "").digest("hex").slice(0, 12) });
        }

        if (route === "POST /v1/push/unsubscribe") {
            const problem = check(bodySchema(path, "post"), body);
            if (problem) return fail(res, entry, 400, ...problem);
            if (body.type === "webpush" ? !body.endpoint : !body.token) {
                return fail(res, entry, 400, "invalid_request", `Send type "webpush" with endpoint, or type "fcm" with token.`);
            }
            entry.status = 200;
            return send(res, 200, { removed: true });
        }

        if (route === "POST /v1/collect") {
            const problem = check(bodySchema(path, "post"), body);
            if (problem) return fail(res, entry, 400, ...problem);
            for (const [i, ev] of body.events.entries()) {
                if (ev.type === "pageview") {
                    if (ev.path !== undefined && !ev.path.startsWith("/")) {
                        return fail(res, entry, 400, "invalid_event", `events[${i}]: path must start with /`);
                    }
                    if (ev.path === undefined && !ev.url) {
                        return fail(res, entry, 400, "invalid_event", `events[${i}]: a pageview needs url or path`);
                    }
                } else if (!EVENT_NAME.test((ev.name ?? "").trim())) {
                    return fail(res, entry, 400, "invalid_event", `events[${i}]: an event needs a name of up to 80 letters, digits, spaces and _ . : -`);
                }
                if (ev.props !== undefined && JSON.stringify(ev.props).length > 2048) {
                    return fail(res, entry, 400, "invalid_event", `events[${i}]: props must be a JSON object of up to 2 KB`);
                }
            }
            entry.status = 202;
            return send(res, 202, fake.analytics
                ? { accepted: body.events.length }
                : { accepted: 0, reason: "statistics are off for this app" });
        }

        return fail(res, entry, 404, "not_found", `no route ${route}`);
    };

    fake.server = http.createServer((req, res) => {
        handle(req, res).catch(error => {
            fake.log.push({ method: req.method, path: req.url, status: 500, error: String(error) });
            if (!res.headersSent) send(res, 500, { error: { code: "internal", message: String(error) } });
        });
    });

    await new Promise(resolve => fake.server.listen(0, "127.0.0.1", resolve));
    fake.url = `http://127.0.0.1:${fake.server.address().port}`;
    return fake;
};
