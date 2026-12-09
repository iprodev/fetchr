// checks youtube through one of its proxies (one of lightwarp's warp
// tunnels) like a download does: the video's info, then the start of its
// file, which is where blocks show up. deploy/monitor.sh runs this for each
// tunnel when youtube doesn't work (src/util/youtube-tunnels.js), to find the
// tunnels whose ip youtube blocks and give only those new accounts.

import { fetch } from "undici";

import youtube from "../services/youtube.js";
import { withService } from "../../misc/proxy.js";
import { describeError } from "../../misc/utils.js";

const BYTES = 200_000;
const TIMEOUT = 60_000;

// [ "ok" | "blocked" | "fail", details ]. "blocked": youtube's bot check, or
// googlevideo refuses the tunnel's links (403), which a new ip fixes.
// "fail": anything else, which a new ip wouldn't change
export const checkTunnel = (proxy, id, { minBytes = 10_000 } = {}) => withService("youtube", async () => {
    let r;
    try {
        r = await youtube({
            id,
            quality: "1080",
            codec: "vp9",
            container: "auto",
            isAudioOnly: true,
            isAudioMuted: false,
        });
    } catch (e) {
        return ["fail", describeError(e)];
    }

    if (r?.error === "youtube.login") return ["blocked", r.error];
    if (r?.error) return ["fail", r.error];

    const link = Array.isArray(r?.urls) ? r.urls[0] : r?.urls;
    if (!link) return ["fail", "no link"];

    let response;
    try {
        response = await fetch(link, {
            headers: { range: `bytes=0-${BYTES - 1}` },
            signal: AbortSignal.timeout(TIMEOUT),
        });
    } catch (e) {
        return ["fail", describeError(e)];
    }

    if (response.status === 403) {
        await response.body?.cancel().catch(() => {});
        return ["blocked", "googlevideo 403"];
    }
    if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return ["fail", `googlevideo ${response.status}`];
    }

    let bytes = 0;
    try {
        for await (const chunk of response.body) {
            bytes += chunk.length;
            if (bytes >= BYTES) break;
        }
    } catch (e) {
        return ["fail", `${describeError(e)} after ${bytes} bytes`];
    }

    return bytes >= minBytes ? ["ok", `${bytes} bytes`] : ["fail", `only ${bytes} bytes`];
}, proxy);
