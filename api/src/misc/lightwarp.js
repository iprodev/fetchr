// lightwarp (github.com/iprodev/LightWarp) runs warp tunnels, each a socks5
// proxy with its own warp account and ip. when a service blocks a tunnel's ip
// (see retryBlocked in proxy.js), lightwarp is asked for a new account for
// that tunnel, which comes with a new ip.
// needs LIGHTWARP_API_URL and LIGHTWARP_API_TOKEN: never without a token.

import { Agent, request } from "undici";

import { env } from "../config.js";
import { describeError } from "./utils.js";
import { onBlockedProxy, unblockProxy, proxyName } from "./proxy.js";

// a tunnel gets a new account at most this often
export const REPLACE_INTERVAL = 15 * 60 * 1000;

const TIMEOUT = 60 * 1000;

// lightwarp is on the internal network, never asked through a proxy
const agent = new Agent();

// proxy -> when its tunnel last got a new account
const replaced = new Map();

export const enabled = () => !!(env.lightwarpURL && env.lightwarpToken);

const ask = async (method, path) => {
    const response = await request(new URL(path, env.lightwarpURL), {
        method,
        headers: { authorization: `Bearer ${env.lightwarpToken}` },
        dispatcher: agent,
        signal: AbortSignal.timeout(TIMEOUT),
    });

    const body = await response.body.json().catch(() => undefined);
    if (response.statusCode !== 200) {
        throw new Error(body?.error ?? `http ${response.statusCode}`);
    }
    return body;
}

// the tunnel (lightwarp's "slot") whose socks5 port is the proxy's
export const tunnelOf = (status, proxy) => {
    const port = Number(new URL(proxy).port) || 1080;
    return status?.slots?.find(
        slot => Number(String(slot.socks).split(":").pop()) === port
    )?.index;
}

// true when the tunnel got a new account
export const replaceTunnel = async (proxy) => {
    if (!enabled()) return false;

    // only tunnels of this lightwarp, e.g. socks5://warp:1081 for http://warp:9090/
    let host;
    try {
        host = new URL(proxy).hostname;
    } catch {
        return false;
    }
    if (host !== new URL(env.lightwarpURL).hostname) return false;

    const last = replaced.get(proxy);
    if (last && Date.now() - last < REPLACE_INTERVAL) return false;
    replaced.set(proxy, Date.now());

    try {
        const tunnel = tunnelOf(await ask("GET", "api/status"), proxy);
        if (!tunnel) {
            console.error(`lightwarp: no tunnel listens on ${proxyName(proxy)}`);
            return false;
        }

        await ask("POST", `api/slots/${tunnel}/replace`);
        // a new ip (lightwarp checks which one a moment later): it's used
        // like the others again
        unblockProxy(proxy);
        console.log(`lightwarp: tunnel ${tunnel} (${proxyName(proxy)}) got a new warp account`);
        return true;
    } catch (e) {
        console.error(`lightwarp: couldn't get a new account for ${proxyName(proxy)}: ${describeError(e)}`);
        return false;
    }
}

export const setup = () => {
    if (env.lightwarpURL && !env.lightwarpToken) {
        console.error("LIGHTWARP_API_URL is ignored without LIGHTWARP_API_TOKEN.");
    }

    return onBlockedProxy(proxy => {
        replaceTunnel(proxy);
    });
}

// for tests: forgets when tunnels were replaced
export const resetLightwarp = () => replaced.clear();
