// notifycenter already builds an announcement's html from escaped text with a
// few tags. it's cleaned again here before it's shown: only these tags stay,
// links only when they go to http(s), and no other attributes.

const allowedTags = new Set([
    "P", "BR", "STRONG", "EM", "DEL", "CODE", "A", "UL", "OL", "LI",
]);

// dropped with everything inside them, the rest of the unknown tags are
// replaced by what's inside them
const droppedTags = new Set([
    "SCRIPT", "STYLE", "TEMPLATE", "IFRAME", "OBJECT", "EMBED", "NOSCRIPT",
    "TEXTAREA", "SELECT", "SVG", "MATH", "HEAD", "TITLE", "META", "LINK",
]);

// an http(s) link as a full url, relative ones against base. anything else
// (javascript:, data:, mailto:, tel:, app links) is null
export const safeUrl = (value: unknown, base: string): string | null => {
    if (typeof value !== "string" || !value.trim()) {
        return null;
    }

    try {
        const url = new URL(value.trim(), base);
        if (url.protocol === "https:" || url.protocol === "http:") {
            return url.href;
        }
    } catch {
        // not a url
    }

    return null;
};

const copy = (from: Node, to: Node, doc: Document, base: string) => {
    for (const node of Array.from(from.childNodes)) {
        if (node.nodeType === 3) {
            to.appendChild(doc.createTextNode(node.textContent ?? ""));
            continue;
        }
        if (node.nodeType !== 1) {
            continue;
        }

        const element = node as Element;
        const tag = element.tagName.toUpperCase();

        if (droppedTags.has(tag)) {
            continue;
        }

        if (!allowedTags.has(tag)) {
            copy(element, to, doc, base);
            continue;
        }

        if (tag === "A") {
            const href = safeUrl(element.getAttribute("href"), base);
            if (!href) {
                copy(element, to, doc, base);
                continue;
            }

            const link = doc.createElement("a");
            link.setAttribute("href", href);
            link.setAttribute("rel", "noopener noreferrer nofollow");
            link.setAttribute("target", "_blank");
            copy(element, link, doc, base);
            to.appendChild(link);
            continue;
        }

        const clean = doc.createElement(tag.toLowerCase());
        copy(element, clean, doc, base);
        to.appendChild(clean);
    }
};

export const sanitizeHtml = (html: string, base: string): string => {
    if (!html || typeof DOMParser === "undefined") {
        return "";
    }

    // a document made by DOMParser is inert: no scripts run, nothing loads
    const doc = new DOMParser().parseFromString(
        `<!doctype html><html><body>${html}</body></html>`,
        "text/html"
    );

    const out = doc.createElement("div");
    copy(doc.body, out, doc, base);

    return out.innerHTML;
};
