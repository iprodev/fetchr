// helpers for the visit statistics sent to notifycenter: pages are named by
// fetchr's own routes (never the address in the browser, which can hold
// links, codes or tokens), and a referrer is only its origin.

const slug = /^[a-z0-9][a-z0-9-]{0,40}$/;

// "/about/[page]" with { page: "privacy" } is "/about/privacy". a parameter
// that isn't a plain name stays as its placeholder, a page that isn't one of
// fetchr's routes is "/not-found"
export const pagePath = (routeId: string | null | undefined, params: Record<string, string> = {}): string => {
    if (!routeId) {
        return "/not-found";
    }

    const parts = routeId
        .split("/")
        .filter(part => part && !/^\(.*\)$/.test(part))
        .map(part => {
            const param = /^\[{1,2}(?:\.\.\.)?([a-zA-Z_]\w*)(?:=\w+)?\]{1,2}$/.exec(part);
            if (!param) return part;

            const value = params[param[1]];
            return value && slug.test(value) ? value : part;
        });

    return "/" + parts.join("/");
};

// where a visitor came from, as an origin ("https://www.google.com"), or ""
// when it's this site, unknown or not a web page
export const referrerOrigin = (referrer: string, ownOrigin: string): string => {
    if (!referrer) return "";

    try {
        const url = new URL(referrer);
        if (url.protocol !== "https:" && url.protocol !== "http:") return "";
        if (url.origin === ownOrigin) return "";
        return url.origin;
    } catch {
        return "";
    }
};

type PrivacySignals = {
    doNotTrack?: string | null;
    msDoNotTrack?: string | null;
    globalPrivacyControl?: boolean;
};

// do not track or global privacy control: then no statistics at all
export const asksNotToTrack = (nav: PrivacySignals, win: { doNotTrack?: string | null } = {}) =>
    nav.doNotTrack === "1"
    || nav.doNotTrack === "yes"
    || nav.msDoNotTrack === "1"
    || win.doNotTrack === "1"
    || nav.globalPrivacyControl === true;

// event names notifycenter accepts: up to 80 letters, digits, spaces and _ . : -
export const eventName = (name: string) =>
    name.replace(/[^\p{L}\p{N}_.: -]/gu, "").trim().slice(0, 80);
