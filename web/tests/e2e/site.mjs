// serves the built site (build/) like deploy/nginx/fetchr-web.conf does:
// cross-origin isolation headers, pages by name, 404.html for the rest.
// /notifycenter.json is whatever the test sets (null: there's none).

import http from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";

const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
};

export const startSite = async ({ root }) => {
    if (!existsSync(join(root, "index.html"))) {
        throw new Error(`no built site in ${root}: run "pnpm build" first (with WEB_DEFAULT_API set)`);
    }

    const site = {
        // what /notifycenter.json answers: an object, a string, or null (404)
        config: null,
        server: null,
        url: "",
        stop() {
            return new Promise(resolve => this.server.close(resolve));
        },
    };

    const file = (path) => {
        const full = normalize(join(root, path));
        if (!full.startsWith(root)) return null;
        try {
            return statSync(full).isFile() ? full : null;
        } catch {
            return null;
        }
    };

    site.server = http.createServer((req, res) => {
        const headers = {
            "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Embedder-Policy": "require-corp",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "Cache-Control": "no-store",
        };
        const path = decodeURIComponent(new URL(req.url, "http://site").pathname);

        if (path === "/notifycenter.json") {
            if (site.config === null) {
                res.writeHead(404, headers);
                return res.end("not found");
            }
            res.writeHead(200, { ...headers, "Content-Type": "application/json" });
            return res.end(typeof site.config === "string" ? site.config : JSON.stringify(site.config));
        }

        // try_files $uri $uri.html $uri/ /404.html
        const found = file(path) ?? file(path + ".html") ?? file(join(path, "index.html"));
        const target = found ?? join(root, "404.html");

        res.writeHead(found ? 200 : 404, {
            ...headers,
            "Content-Type": types[extname(target)] ?? "application/octet-stream",
        });
        res.end(readFileSync(target));
    });

    await new Promise(resolve => site.server.listen(0, "127.0.0.1", resolve));
    site.url = `http://localhost:${site.server.address().port}`;
    return site;
};
