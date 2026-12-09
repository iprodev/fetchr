import { describe, expect, it } from "vitest";
import { safeUrl, sanitizeHtml } from "$lib/notifycenter/sanitize";

const base = "https://fetchr.example";

describe("safeUrl", () => {
    it("keeps http(s) links as full urls", () => {
        expect(safeUrl("https://example.com/a?b=1", base)).toBe("https://example.com/a?b=1");
        expect(safeUrl("http://example.com", base)).toBe("http://example.com/");
        expect(safeUrl("/settings/privacy", base)).toBe("https://fetchr.example/settings/privacy");
        expect(safeUrl("  https://example.com  ", base)).toBe("https://example.com/");
    });

    it("refuses every other scheme", () => {
        for (const bad of [
            "javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>", "vbscript:x", "mailto:a@b.c",
            "tel:123", "file:///etc/passwd", "intent://x", "",
        ]) {
            expect(safeUrl(bad, base)).toBeNull();
        }
        expect(safeUrl(null, base)).toBeNull();
        expect(safeUrl(42, base)).toBeNull();
    });
});

describe("sanitizeHtml", () => {
    const clean = (html: string) => sanitizeHtml(html, base);

    it("keeps the allowed tags without attributes", () => {
        expect(clean('<p class="x" style="color:red" onclick="alert(1)">hi <strong>there</strong></p>'))
            .toBe("<p>hi <strong>there</strong></p>");
        expect(clean("<ul><li>a</li><li><em>b</em></li></ul><ol><li><code>c</code></li></ol><del>d</del><br>"))
            .toBe("<ul><li>a</li><li><em>b</em></li></ul><ol><li><code>c</code></li></ol><del>d</del><br>");
    });

    it("drops scripts, styles and embedded things with what's inside", () => {
        expect(clean("a<script>alert(1)</script>b")).toBe("ab");
        expect(clean("a<style>p{}</style>b")).toBe("ab");
        expect(clean('a<iframe src="https://evil.example"></iframe>b')).toBe("ab");
        expect(clean("a<svg><script>alert(1)</script></svg>b")).toBe("ab");
        expect(clean("a<math><mi>x</mi></math>b")).toBe("ab");
        expect(clean("a<template><img src=x onerror=alert(1)></template>b")).toBe("ab");
        expect(clean("a<noscript><p>x</p></noscript>b")).toBe("ab");
    });

    it("unwraps other tags and keeps their text", () => {
        expect(clean('<div><span style="x">text</span></div>')).toBe("text");
        expect(clean("<h1>big</h1>")).toBe("big");
        expect(clean('<img src="x" onerror="alert(1)">after')).toBe("after");
    });

    it("keeps http(s) links, opened safely", () => {
        expect(clean('<a href="https://example.com" onclick="x" target="_self">go</a>'))
            .toBe('<a href="https://example.com/" rel="noopener noreferrer nofollow" target="_blank">go</a>');
        expect(clean('<a href="/about/privacy">policy</a>'))
            .toBe('<a href="https://fetchr.example/about/privacy" rel="noopener noreferrer nofollow" target="_blank">policy</a>');
    });

    it("turns other links into text", () => {
        expect(clean('<a href="javascript:alert(1)">x</a>')).toBe("x");
        expect(clean('<a href="data:text/html,hi">x</a>')).toBe("x");
        expect(clean("<a>x</a>")).toBe("x");
    });

    it("escapes text", () => {
        expect(clean("1 &lt; 2 &amp;&amp; <b>3</b> > 2")).toBe("1 &lt; 2 &amp;&amp; 3 &gt; 2");
    });

    it("leaves nothing that could run", () => {
        const html = clean(
            '<p><a href="java&#x09;script:alert(1)">a</a><img src=x onerror=alert(1)>'
            + '<form action="https://evil.example"><input></form><object data="x"></object>'
            + '<p onmouseover="alert(1)">b</p><base href="https://evil.example"></p>'
        );
        expect(html).not.toMatch(/on\w+=|javascript|<img|<form|<input|<object|<base/i);
    });

    it("is empty for nothing", () => {
        expect(clean("")).toBe("");
    });
});
