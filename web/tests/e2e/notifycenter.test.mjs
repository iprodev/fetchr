// end-to-end tests of fetchr's notifycenter integration in a real browser
// (chromium through playwright), against the built site and a fake
// notifycenter that is as strict as the real one (notifycenter/fake.mjs).
//
//   WEB_DEFAULT_API=https://api.example.com pnpm build
//   pnpm test:e2e
//
// only made-up keys are used here.

import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, randomBytes } from "node:crypto";

import { chromium } from "playwright";

import { startSite } from "./site.mjs";
import { startFakeNotifyCenter } from "./notifycenter/fake.mjs";

const KEY = "pk_ExampleExampleExample1";
const root = fileURLToPath(new URL("../../build", import.meta.url));

let browser, site, fake;
let context, page;
let consoleErrors = [];

const version = () => JSON.parse(readFileSync(`${root}/version.json`, "utf8")).version;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const waitFor = async (what, check, timeout = 10000) => {
    const end = Date.now() + timeout;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await sleep(50);
    }
};

const inboxEvents = () => fake.requests("/v1/inbox/events").flatMap(r => r.body.events);
const eventsOf = (id) => inboxEvents().filter(e => e.id === id).map(e => e.type);

const open = async (path = "/", options = {}) => {
    const { init, permissions, ...contextOptions } = options;
    context = await browser.newContext({ locale: "en-US", ...contextOptions });
    if (permissions) await context.grantPermissions(permissions, { origin: site.url });
    if (init) await context.addInitScript(...[].concat(init));

    page = await context.newPage();
    page.on("console", message => {
        if (message.type() === "error") consoleErrors.push(message.text());
    });
    page.on("pageerror", error => consoleErrors.push(String(error)));

    await page.goto(site.url + path);
    return page;
};

// what the toasts, banners and dialogs from notifycenter look like here
const toast = (fields = {}) => ({
    id: "n_toast",
    display: "toast",
    level: "info",
    title: "hello from notifycenter",
    text: "plain text",
    html: "<p>plain text</p>",
    locale: "en",
    priority: 0,
    dismissible: true,
    createdAt: "2026-12-01T00:00:00Z",
    ...fields,
});

before(async () => {
    // the full chromium in its new headless mode: the older headless shell
    // has no notifications (Notification.permission is always "denied")
    browser = await chromium.launch({ channel: "chromium" });
    site = await startSite({ root });
    fake = await startFakeNotifyCenter({ key: KEY });
});

after(async () => {
    await browser?.close();
    await site?.stop();
    await fake?.stop();
});

beforeEach(() => {
    fake.reset();
    site.config = { server: fake.url, key: KEY };
    consoleErrors = [];
});

afterEach(async () => {
    await context?.close();
    context = undefined;
    // whatever fetchr sent, notifycenter took it
    assert.deepEqual(fake.errors().map(e => `${e.method} ${e.path}: ${e.error}`), []);
});

describe("configuration", () => {
    test("without /notifycenter.json everything is off", async () => {
        site.config = null;
        await open("/settings/appearance");
        await sleep(1500);

        assert.equal(fake.log.length, 0);
        assert.equal(await page.locator('a[href="/settings/notifications"]').count(), 0);
        assert.equal(await page.locator(".notify-card").count(), 0);
    });

    test("a secret key is refused, and stays out of the console", async () => {
        site.config = { server: fake.url, key: "sk_ExampleExampleExample1" };
        await open("/");
        await sleep(1500);

        assert.equal(fake.log.length, 0);
        assert.ok(consoleErrors.some(e => e.includes("secret key")));
        assert.ok(consoleErrors.every(e => !e.includes("ExampleExample")));
    });

    test("an address that isn't https is refused", async () => {
        site.config = { server: "http://nc.example.com", key: KEY };
        await open("/");
        await sleep(1000);
        assert.equal(fake.log.length, 0);
    });
});

describe("announcements", () => {
    test("asks as this device: random id, platform, locale, version and tags", async () => {
        await open("/");
        const [inbox] = await waitFor("the inbox", () => fake.requests("/v1/inbox").length && fake.requests("/v1/inbox"));

        const user = await page.evaluate(() => localStorage.getItem("nc:device"));
        assert.match(user, /^anon-[0-9a-f]{32}$/);
        assert.deepEqual(inbox.query, {
            key: KEY,
            user,
            platform: "web",
            locale: "en",
            version: version(),
            tags: "linux",
        });

        // the live stream, as the same device
        const [stream] = await waitFor("the stream", () => fake.requests("/v1/stream").length && fake.requests("/v1/stream"));
        assert.deepEqual(stream.query, { key: KEY, user });
    });

    test("a toast shows every field in fetchr's design, and reports what was done", async () => {
        fake.items = [toast({
            level: "success",
            title: "new: faster downloads",
            html: '<p>read <a href="https://example.com/post">the post</a></p><script>window.hacked = 1</script>'
                + '<img src="x" onerror="window.hacked = 2">',
            imageUrl: `${fake.url}/__test/image.png`,
            url: "https://example.com/news",
            actions: [
                { id: "bad", label: "bad link", url: "javascript:window.hacked = 3" },
                { id: "privacy", label: "privacy", url: "/settings/privacy" },
            ],
            appearance: { position: "bottom-start", size: "large", duration: 0 },
        })];

        await open("/");
        const card = page.locator("#notify-n_toast");
        await card.waitFor();

        assert.deepEqual(
            (await card.getAttribute("class")).split(/\s+/).filter(c => !c.startsWith("s-") && !c.startsWith("svelte-")).sort(),
            ["align-start", "clickable", "has-image", "notify-card", "side-bottom", "size-large", "toast", "tone-success"],
        );
        assert.equal(await card.getAttribute("role"), "status");
        assert.equal(await card.locator(".notify-title").innerText(), "new: faster downloads");
        assert.equal(await card.locator(".notify-title a").getAttribute("href"), "https://example.com/news");

        // the text, cleaned
        const html = await card.locator(".notify-html").innerHTML();
        assert.doesNotMatch(html, /script|onerror|<img/);
        const link = card.locator(".notify-html a");
        assert.equal(await link.getAttribute("href"), "https://example.com/post");
        assert.equal(await link.getAttribute("target"), "_blank");
        assert.equal(await link.getAttribute("rel"), "noopener noreferrer nofollow");

        // the picture, loaded with cors under cross-origin isolation
        await waitFor("the picture", () => card.locator("img.notify-image.loaded").count());

        assert.deepEqual(await card.locator(".notify-action").allInnerTexts(), ["bad link", "privacy"]);
        await waitFor("seen", () => eventsOf("n_toast").includes("seen"));

        // a link that isn't http(s) isn't opened
        await card.locator(".notify-action", { hasText: "bad link" }).click();
        await waitFor("a click", () => eventsOf("n_toast").includes("click"));
        assert.equal(await page.evaluate(() => window.hacked), undefined);

        // an action into fetchr navigates inside the app
        await waitFor("the toast closing", async () => !(await card.count()));
        assert.equal(await page.evaluate(() => window.hacked), undefined);
    });

    test("an action link into fetchr goes there", async () => {
        fake.items = [toast({ actions: [{ id: "privacy", label: "privacy", url: "/settings/privacy" }], appearance: { duration: 0 } })];
        await open("/");
        await page.locator("#notify-n_toast .notify-action").click();
        await page.waitForURL(`${site.url}/settings/privacy`);
        await waitFor("a click", () => eventsOf("n_toast").includes("click"));
    });

    test("persian, kurdish and arabic read right to left", async () => {
        fake.items = [toast({ title: "نسخه‌ی تازه آمد", text: "سلام", html: "<p>سلام</p>", locale: "fa", appearance: { duration: 0 } })];
        await open("/");
        const card = page.locator("#notify-n_toast");
        await card.waitFor();
        assert.equal(await card.getAttribute("dir"), "rtl");
        assert.equal(await card.getAttribute("lang"), "fa");
    });

    test("a picture without cors is left out instead of breaking", async () => {
        fake.items = [toast({ imageUrl: `${fake.url}/__test/no-cors.png`, appearance: { duration: 0 } })];
        await open("/");
        await page.locator("#notify-n_toast").waitFor();
        await waitFor("the picture to be left out", async () => !(await page.locator("#notify-n_toast img").count()));
    });

    test("a toast closes by itself after its duration, which isn't a dismissal, and is shown once", async () => {
        fake.items = [toast({ appearance: { duration: 1 } })];
        await open("/");
        await page.locator("#notify-n_toast").waitFor();
        await page.locator("#notify-n_toast").waitFor({ state: "detached", timeout: 4000 });
        await sleep(500);
        assert.deepEqual(eventsOf("n_toast"), ["seen"]);

        await page.reload();
        await waitFor("the inbox again", () => fake.requests("/v1/inbox").length >= 2);
        await sleep(500);
        assert.equal(await page.locator("#notify-n_toast").count(), 0);
    });

    test("a delay holds it back", async () => {
        fake.items = [toast({ appearance: { delay: 2, duration: 0 } })];
        await open("/");
        await waitFor("the inbox", () => fake.requests("/v1/inbox").length);
        await sleep(1000);
        assert.equal(await page.locator("#notify-n_toast").count(), 0);
        await page.locator("#notify-n_toast").waitFor({ timeout: 4000 });
    });

    test("banners: one that can't be closed, one that can", async () => {
        fake.items = [
            toast({ id: "n_fixed", display: "banner", level: "warning", title: "youtube is down", dismissible: false, appearance: { position: "top" } }),
            toast({ id: "n_bottom", display: "banner", title: "new look", appearance: { position: "bottom", size: "small" } }),
        ];
        await open("/");

        const fixed = page.locator("#notify-n_fixed");
        const bottom = page.locator("#notify-n_bottom");
        await fixed.waitFor();
        await bottom.waitFor();

        assert.equal(await fixed.getAttribute("role"), "alert");
        assert.equal(await fixed.locator(".notify-close").count(), 0);
        assert.match(await bottom.getAttribute("class"), /side-bottom/);

        await bottom.locator(".notify-close").click();
        await bottom.waitFor({ state: "detached" });
        await waitFor("the dismissal", () => eventsOf("n_bottom").includes("dismiss"));

        await page.reload();
        await page.locator("#notify-n_fixed").waitFor();
        await sleep(500);
        assert.equal(await page.locator("#notify-n_bottom").count(), 0);
    });

    test("a dialog that can be closed: escape, and it's reported", async () => {
        fake.items = [toast({ id: "n_modal", display: "modal", title: "welcome", url: "https://example.com/tour", appearance: { size: "small" } })];
        await open("/");

        const dialog = page.locator("dialog#notify-n_modal");
        await dialog.waitFor();
        assert.equal(await dialog.evaluate(d => d.open && d.matches(":modal")), true);
        assert.deepEqual(await dialog.locator(".notify-button").allInnerTexts(), ["open", "close"]);

        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await waitFor("the dismissal", () => eventsOf("n_modal").includes("dismiss"));
    });

    test("a dialog that can't be closed stays", async () => {
        fake.items = [toast({
            id: "n_modal",
            display: "modal",
            level: "error",
            title: "please update",
            dismissible: false,
            actions: [{ id: "ok", label: "i see" }],
        })];
        await open("/");

        const dialog = page.locator("dialog#notify-n_modal");
        await dialog.waitFor();
        assert.equal(await dialog.locator(".dialog-body").getAttribute("role"), "alertdialog");
        assert.deepEqual(await dialog.locator(".notify-button").allInnerTexts(), ["i see"]);

        await page.keyboard.press("Escape");
        await page.mouse.click(5, 5);
        await dialog.locator(".notify-button").click();
        await waitFor("a click", () => eventsOf("n_modal").includes("click"));
        await sleep(300);

        assert.equal(await dialog.evaluate(d => d.open), true);
        assert.ok(!eventsOf("n_modal").includes("dismiss"));
    });

    test("the live stream brings new ones, and is open only while the page is visible", async () => {
        await open("/");
        await waitFor("the stream", () => fake.streams.size === 1);

        fake.items = [toast({ id: "n_live", appearance: { duration: 0 } })];
        fake.publish("changed");
        await page.locator("#notify-n_live").waitFor();

        const setVisible = (visible) => page.evaluate((visible) => {
            Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visible ? "visible" : "hidden" });
            document.dispatchEvent(new Event("visibilitychange"));
        }, visible);

        await setVisible(false);
        await waitFor("the stream to close", () => fake.streams.size === 0);
        const asked = fake.requests("/v1/inbox").length;
        await sleep(500);
        assert.equal(fake.requests("/v1/inbox").length, asked);

        await setVisible(true);
        await waitFor("the stream to open again", () => fake.streams.size === 1);
        await waitFor("the inbox again", () => fake.requests("/v1/inbox").length > asked);
    });
});

describe("statistics", () => {
    const collected = () => fake.requests("/v1/collect").map(r => r.body);
    const views = () => collected().flatMap(b => b.events.filter(e => e.type === "pageview").map(e => ({ ...e, who: b.user ? (b.anonymous ? "anonymous" : "user") : "nobody" })));
    const events = () => collected().flatMap(b => b.events.filter(e => e.type === "event").map(e => ({ name: e.name, props: e.props, who: b.user ? (b.anonymous ? "anonymous" : "user") : "nobody" })));

    test("page views by route without the id, events with it, and consent", async () => {
        fake.analytics = true;
        await open("/?u=https%3A%2F%2Fyoutube.com%2Fwatch%3Fv%3Dsecret#also-secret");

        const banner = page.locator("#notify-consent");
        await banner.waitFor();
        await waitFor("statistics", () => views().length && events().length >= 2);

        assert.deepEqual(views(), [{ type: "pageview", path: "/", who: "nobody" }]);
        assert.deepEqual(
            events().sort((a, b) => a.name.localeCompare(b.name)),
            [
                { name: "appearance", props: { theme: "light" }, who: "user" },
                { name: "language", props: { lang: "en" }, who: "user" },
            ],
        );
        for (const body of collected()) {
            if (body.user) assert.match(body.user, /^anon-[0-9a-f]{32}$/);
        }

        // nothing from the address, ever
        assert.ok(fake.log.every(entry => !entry.raw.includes("secret") && !JSON.stringify(entry.query).includes("secret")));

        await banner.locator(".notify-action", { hasText: "allow" }).click();
        await banner.waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("settings")).privacy.rememberDevice), true);

        // now as the remembered (still anonymous) device
        await page.goto(site.url + "/about/privacy");
        await page.locator("#notifycenter").waitFor();
        await waitFor("a page view", () => views().some(v => v.path === "/about/privacy"));
        assert.deepEqual(views().filter(v => v.path === "/about/privacy"), [{ type: "pageview", path: "/about/privacy", who: "anonymous" }]);
        await sleep(300);
        assert.equal(await page.locator("#notify-consent").count(), 0);
    });

    test("taking consent back makes this browser someone new", async () => {
        fake.analytics = true;
        await open("/settings/privacy");
        await page.locator("#notify-consent").waitFor();
        await page.locator("#notify-consent .notify-action", { hasText: "allow" }).click();
        const before = await page.evaluate(() => localStorage.getItem("nc:device"));

        const toggle = page.locator("#setting-toggle-privacy-rememberDevice button");
        assert.equal(await toggle.getAttribute("aria-checked"), "true");
        await toggle.click();

        const after = await waitFor("a new id", async () => {
            const id = await page.evaluate(() => localStorage.getItem("nc:device"));
            return id !== before && id;
        });
        assert.match(after, /^anon-[0-9a-f]{32}$/);
        await waitFor("the inbox as the new device", () => fake.requests("/v1/inbox").some(r => r.query.user === after));
    });

    test("nothing is sent when the browser asks not to be tracked", async () => {
        fake.analytics = true;
        await open("/", { init: () => Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true }) });
        await waitFor("the inbox", () => fake.requests("/v1/inbox").length);
        await sleep(2500);

        assert.equal(fake.requests("/v1/collect").length, 0);
        assert.equal(await page.locator("#notify-consent").count(), 0);
    });

    test("nothing is sent when notifycenter doesn't count visits", async () => {
        await open("/");
        await waitFor("the inbox", () => fake.requests("/v1/inbox").length);
        await sleep(2500);
        assert.equal(fake.requests("/v1/collect").length, 0);
        assert.equal(await page.locator("#notify-consent").count(), 0);
    });
});

describe("web push", () => {
    // headless chromium has no push service: the browser's subscription is
    // replaced by one with real-looking keys. everything else is real: the
    // permission, the service worker, the push and notifications.
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const browserKeys = {
        p256dh: publicKey.export({ format: "der", type: "spki" }).subarray(-65).toString("base64url"),
        auth: randomBytes(16).toString("base64url"),
    };
    const ENDPOINT = "https://fcm.googleapis.com/fcm/send/fetchr-e2e-subscription";

    const pushStub = ([endpoint, { p256dh, auth }]) => {
        const key = "fetchr-test-subscription";

        const make = (options) => ({
            endpoint,
            expirationTime: null,
            options,
            getKey: () => null,
            toJSON() {
                return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh, auth } };
            },
            async unsubscribe() {
                localStorage.removeItem(key);
                window.__unsubscribed = (window.__unsubscribed ?? 0) + 1;
                return true;
            },
        });

        PushManager.prototype.subscribe = async function (options) {
            localStorage.setItem(key, "1");
            return make({ userVisibleOnly: options.userVisibleOnly, applicationServerKey: options.applicationServerKey.buffer ?? options.applicationServerKey });
        };
        PushManager.prototype.getSubscription = async function () {
            return localStorage.getItem(key) ? make({ applicationServerKey: null }) : null;
        };
    };

    test("the switch subscribes with {endpoint, keys} only, keeps it in step, and unsubscribes", async () => {
        await open("/settings/notifications", { permissions: ["notifications"], init: [pushStub, [ENDPOINT, browserKeys]] });

        const toggle = page.locator("#push-toggle button[role=switch]");
        await toggle.waitFor();
        assert.equal(await toggle.getAttribute("aria-checked"), "false");

        await toggle.click();
        const [sub] = await waitFor("the subscription", () => fake.requests("/v1/push/subscriptions").length && fake.requests("/v1/push/subscriptions"));
        const user = await page.evaluate(() => localStorage.getItem("nc:device"));

        assert.deepEqual(sub.body, {
            user,
            type: "webpush",
            subscription: {
                endpoint: ENDPOINT,
                keys: browserKeys,
            },
            platform: "web",
            locale: "en",
            version: version(),
            tags: ["linux"],
        });
        await waitFor("the switch", async () => await toggle.getAttribute("aria-checked") === "true");

        // the service worker is fetchr's, for push only
        const worker = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/"))?.active?.scriptURL);
        assert.equal(worker, `${site.url}/service-worker.js`);

        // another language: notifycenter's copy is updated on the next start
        await page.evaluate(() => {
            const settings = JSON.parse(localStorage.getItem("settings") ?? "{}");
            settings.appearance = { ...settings.appearance, autoLanguage: false, language: "ru" };
            localStorage.setItem("settings", JSON.stringify(settings));
        });
        await page.reload();
        await waitFor("the update", () => fake.requests("/v1/push/subscriptions").length === 2);
        assert.equal(fake.requests("/v1/push/subscriptions")[1].body.locale, "ru");

        // nothing new: nothing sent
        await page.reload();
        await waitFor("the inbox", () => fake.requests("/v1/inbox").length >= 3);
        await sleep(1000);
        assert.equal(fake.requests("/v1/push/subscriptions").length, 2);

        await page.locator("#push-toggle button[role=switch]").click();
        const [unsub] = await waitFor("the unsubscription", () => fake.requests("/v1/push/unsubscribe").length && fake.requests("/v1/push/unsubscribe"));
        assert.deepEqual(unsub.body, { type: "webpush", endpoint: ENDPOINT });
        // notifycenter first, then the browser
        await waitFor("the browser's unsubscription", () => page.evaluate(() => window.__unsubscribed === 1));
        await waitFor("the switch", async () => await page.locator("#push-toggle button[role=switch]").getAttribute("aria-checked") === "false");
    });

    test("a push reaches the service worker, shows a notification, and its click is reported", async () => {
        await open("/settings/notifications", { permissions: ["notifications"], init: [pushStub, [ENDPOINT, browserKeys]] });
        await page.locator("#push-toggle button[role=switch]").click();
        await waitFor("the subscription", () => fake.requests("/v1/push/subscriptions").length);
        await page.evaluate(() => navigator.serviceWorker.ready);

        const cdp = await context.newCDPSession(page);
        const registrations = [];
        cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations: r }) => registrations.push(...r));
        await cdp.send("ServiceWorker.enable");
        const registration = await waitFor("the registration", () => registrations.find(r => r.scopeURL === `${site.url}/` && !r.isDeleted));

        const message = {
            nc: 1,
            id: "n_push",
            title: "youtube works again",
            body: "downloads from youtube are back.",
            level: "success",
            display: "toast",
            dir: "ltr",
            lang: "en",
            url: `${site.url}/updates`,
            image: "",
            actions: [{ id: "status", label: "status", url: `${site.url}/about/general` }],
            track: { key: KEY, user: "anon-0", hash: "" },
            delivery: "dlv_ExampleDeliveryToken",
        };
        await cdp.send("ServiceWorker.deliverPushMessage", {
            origin: site.url,
            registrationId: registration.registrationId,
            data: JSON.stringify(message),
        });

        const shown = await waitFor("the notification", () => page.evaluate(async () => {
            const reg = await navigator.serviceWorker.ready;
            const list = await reg.getNotifications();
            return list.length && list.map(n => ({
                title: n.title, body: n.body, tag: n.tag, dir: n.dir, lang: n.lang,
                icon: n.icon, actions: n.actions.map(a => ({ action: a.action, title: a.title })),
                requireInteraction: n.requireInteraction,
            }));
        }));
        assert.deepEqual(shown, [{
            title: "youtube works again",
            body: "downloads from youtube are back.",
            tag: "nc-n_push",
            dir: "ltr",
            lang: "en",
            icon: `${site.url}/icons/android-chrome-192x192.png`,
            actions: [{ action: "nc-0", title: "status" }],
            requireInteraction: false,
        }]);

        // a tap on its button, as the browser would send it
        const [worker] = context.serviceWorkers().length
            ? context.serviceWorkers()
            : [await context.waitForEvent("serviceworker")];
        await worker.evaluate(async () => {
            const [notification] = await self.registration.getNotifications();
            self.dispatchEvent(new NotificationEvent("notificationclick", { notification, action: "nc-0" }));
        });

        const [opened] = await waitFor("the open report", () => fake.requests("/v1/push/opened").length && fake.requests("/v1/push/opened"));
        assert.deepEqual(opened.body, { delivery: "dlv_ExampleDeliveryToken" });
        await waitFor("the notification to close", () => page.evaluate(async () =>
            (await (await navigator.serviceWorker.ready).getNotifications()).length === 0));
    });

    test("offered once on first open, in fetchr's design", async () => {
        await open("/");
        const card = page.locator("#notify-push-offer");
        await card.waitFor({ timeout: 8000 });
        assert.deepEqual(await card.locator(".notify-action").allInnerTexts(), ["turn on", "not now"]);

        await card.locator(".notify-action", { hasText: "not now" }).click();
        await card.waitFor({ state: "detached" });

        await page.reload();
        await waitFor("the inbox", () => fake.requests("/v1/inbox").length >= 2);
        await sleep(4000);
        assert.equal(await page.locator("#notify-push-offer").count(), 0);
    });

    test("iphone and ipad in safari get a home screen hint instead", async () => {
        const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
        await open("/settings/notifications", { userAgent: iphone, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        const hint = page.locator("#push-description");
        await waitFor("the hint", async () => (await hint.innerText()).includes("home screen"));
        assert.equal(await page.locator("#push-toggle button[role=switch]").count(), 0);
        assert.equal(fake.requests("/v1/inbox")[0].query.tags, "ios");
    });

    test("blocked notifications are explained", async () => {
        await open("/", {});
        const cdp = await context.newCDPSession(page);
        const { targetInfo } = await cdp.send("Target.getTargetInfo");
        await cdp.send("Browser.setPermission", {
            permission: { name: "notifications" },
            setting: "denied",
            origin: site.url,
            browserContextId: targetInfo.browserContextId,
        });
        await page.goto(site.url + "/settings/notifications");

        const text = page.locator("#push-description");
        await waitFor("the explanation", async () => (await text.innerText()).includes("blocks notifications"));
        assert.equal(await page.locator("#push-toggle button[role=switch]").count(), 0);
    });

    test("no switch when notifycenter has no web push", async () => {
        fake.webPush = false;
        await open("/settings/notifications", { permissions: ["notifications"] });
        const text = page.locator("#push-description");
        await waitFor("the message", async () => (await text.innerText()).includes("aren't available"));
        assert.equal(await page.locator("#push-toggle button[role=switch]").count(), 0);
    });
});
