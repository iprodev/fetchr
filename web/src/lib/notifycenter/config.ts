// notifycenter (github.com/iprodev/NotifyCenter) sends fetchr's announcements
// and push notifications and counts visits. where it is and the app's public
// key come from /notifycenter.json on fetchr's own server (install.sh writes
// it from the server's .env): { "server": "https://…", "key": "pk_…" }.
// without that file, or with anything wrong in it, everything about
// notifycenter is off.

export type NcConfig = {
    // e.g. https://nc.example.com, without a slash at the end
    server: string;
    // the app's public key, made for browsers
    key: string;
};

export const CONFIG_PATH = "/notifycenter.json";

const localHosts = ["localhost", "127.0.0.1", "[::1]"];

export const parseConfig = (value: unknown): NcConfig | null => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return null;
    }

    const { server, key } = value as Record<string, unknown>;
    if (typeof server !== "string" || typeof key !== "string") {
        return null;
    }

    // the secret key (sk_…) is only for servers, a page must never have it
    if (key.startsWith("sk_")) {
        console.error("notifycenter: a secret key (sk_…) doesn't belong in the browser, notifycenter stays off");
        return null;
    }
    if (!/^pk_[A-Za-z0-9_-]{8,128}$/.test(key)) {
        return null;
    }

    let url: URL;
    try {
        url = new URL(server);
    } catch {
        return null;
    }

    // https only, plain http just on this computer (for tests)
    const local = url.protocol === "http:" && localHosts.includes(url.hostname);
    if (url.protocol !== "https:" && !local) {
        return null;
    }
    if (url.username || url.password || url.search || url.hash) {
        return null;
    }

    return {
        server: (url.origin + url.pathname).replace(/\/+$/, ""),
        key,
    };
};

export const loadConfig = async (): Promise<NcConfig | null> => {
    try {
        const response = await fetch(CONFIG_PATH, {
            cache: "no-cache",
            credentials: "omit",
        });
        if (!response.ok) return null;
        return parseConfig(await response.json());
    } catch {
        return null;
    }
};
