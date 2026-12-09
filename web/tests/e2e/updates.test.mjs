// the updates page in a page that stayed open through an update of fetchr:
// the new version on the server doesn't have the old version's changelog
// files anymore.
//
//   WEB_DEFAULT_API=https://api.example.com pnpm build
//   pnpm test:e2e

import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { startSite } from "./site.mjs";

const root = fileURLToPath(new URL("../../build", import.meta.url));

let browser, site, context, page;

// requests for code files fail while this is set, like after an update
let missingCode = false;
// what /_app/version.json says, null: the real one
let serverVersion = null;

before(async () => {
    browser = await chromium.launch();
    site = await startSite({ root });
});

after(async () => {
    await browser?.close();
    await site?.stop();
});

beforeEach(async () => {
    missingCode = false;
    serverVersion = null;

    context = await browser.newContext({ locale: "en-US" });
    page = await context.newPage();

    await page.route("**/_app/immutable/**", route =>
        missingCode ? route.fulfill({ status: 404, body: "not found" }) : route.fallback());
    await page.route("**/_app/version.json", route =>
        serverVersion
            ? route.fulfill({ contentType: "application/json", body: JSON.stringify({ version: serverVersion }) })
            : route.fallback());

    await page.goto(site.url + "/updates");
    await page.locator(".changelog-title").waitFor();
});

afterEach(async () => {
    await context?.close();
});

const older = () => page.locator('button[aria-label*="older"]:visible').first();

const shown = () => page.evaluate(() => ({
    hash: location.hash,
    title: document.querySelector(".changelog-title")?.textContent?.trim() ?? null,
}));

test("an old page reloads with the new version when its changelog is gone", async () => {
    const first = await shown();

    // fetchr was updated on the server while the page was open
    missingCode = true;
    serverVersion = "a-newer-build";

    // the server keeps answering like the new version until the page reloads
    const reloading = page.waitForRequest(request => request.isNavigationRequest())
        .then(() => {
            missingCode = false;
            serverVersion = null;
        });
    await older().click();
    await reloading;
    await page.waitForLoadState("load");

    await page.locator(".changelog-title").waitFor();
    const now = await shown();
    assert.notEqual(now.hash, first.hash, "the older changelog is shown after the reload");
    assert.ok(now.title, "with its content");
});

test("a changelog that can't be loaded (no update) says so and can be retried", async () => {
    const first = await shown();

    missingCode = true;
    await older().click();

    const error = page.locator(".changelog-error");
    await error.waitFor();
    assert.match(await error.textContent(), /couldn't load this changelog/);
    assert.equal(await page.locator(".changelog-title").count(), 0);

    // trying again loads the page again, the browser may remember the failure
    missingCode = false;
    const reloading = page.waitForRequest(request => request.isNavigationRequest());
    await error.locator("button").click();
    await reloading;
    await page.waitForLoadState("load");
    await page.locator(".changelog-title").waitFor();

    const now = await shown();
    assert.notEqual(now.hash, first.hash);
    assert.ok(now.title);
});
