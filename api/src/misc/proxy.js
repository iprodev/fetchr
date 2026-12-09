// outgoing proxy support:
// - http(s) and socks (socks4, socks5) proxies via HTTP_PROXY/HTTPS_PROXY
// - per-service proxies via SERVICE_PROXIES, e.g. "youtube=socks5://host:1080",
//   or several for one service: "youtube=socks5://warp:1080|socks5://warp:1081"
//
// services make requests with the global dispatcher, so the service a request
// belongs to is tracked with AsyncLocalStorage (see withService) and the
// global dispatcher picks the matching proxy.
//
// a service with several proxies (e.g. warp tunnels, each with its own ip)
// uses one of them for the whole request: the lookup and the tunnels of its
// files, since files may only work for the ip that asked for them. a proxy
// whose ip the service blocks is used last for a while (see retryBlocked).

import { AsyncLocalStorage } from "node:async_hooks";
import { SocksClient } from "socks";
import { Agent, ProxyAgent, EnvHttpProxyAgent, Dispatcher, buildConnector } from "undici";

const SOCKS_PROTOCOLS = {
    "socks:": 5,
    "socks5:": 5,
    "socks5h:": 5,
    "socks4:": 4,
    "socks4a:": 4,
};

const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

export const DIRECT = "direct";

const serviceContext = new AsyncLocalStorage();

// tunnels of a service use its proxy too (e.g. "youtube-subtitles" -> "youtube"),
// also files yt-dlp found for a service's link ("generic-youtube" -> "youtube")
const baseService = (service) => String(service ?? "")
    .replace(/-(subtitles|cover)$/, "")
    .replace(/^generic-(?=.)/, "");

// proxy: the one a tunnel's request used, otherwise one is picked
export const withService = (service, fn, proxy) => {
    const base = baseService(service);
    return serviceContext.run({ service: base, proxy: proxy ?? pickProxy(base) }, fn);
}

export const currentService = () => serviceContext.getStore()?.service;

// the proxy of the current request, if its service has its own
export const currentProxy = () => serviceContext.getStore()?.proxy;

export const isSocksURL = (url) => {
    try {
        return new URL(url).protocol in SOCKS_PROTOCOLS;
    } catch {
        return false;
    }
}

export const validateProxyURL = (input) => {
    let url;
    try {
        url = new URL(input);
    } catch {
        throw new Error(`invalid proxy url: ${input}`);
    }

    if (!(url.protocol in SOCKS_PROTOCOLS) && !HTTP_PROTOCOLS.has(url.protocol)) {
        throw new Error(`unsupported proxy protocol: ${url.protocol}`);
    }

    if (!url.hostname) {
        throw new Error(`proxy url has no host: ${input}`);
    }

    return url;
}

const socksConnector = (proxyUrl, tlsOptions = {}) => {
    const url = validateProxyURL(proxyUrl);
    const type = SOCKS_PROTOCOLS[url.protocol];

    const proxy = {
        host: url.hostname.replace(/^\[(.*)\]$/, "$1"),
        port: Number(url.port) || 1080,
        type,
        userId: url.username ? decodeURIComponent(url.username) : undefined,
        password: url.password ? decodeURIComponent(url.password) : undefined,
    };

    // tls (for https destinations) runs on top of the socks tunnel
    const tlsConnect = buildConnector(tlsOptions);

    return async (options, callback) => {
        const https = options.protocol === "https:";
        const port = Number(options.port) || (https ? 443 : 80);

        let socket;
        try {
            // the proxy resolves the hostname, so dns doesn't leak locally
            ({ socket } = await SocksClient.createConnection({
                proxy,
                command: "connect",
                destination: {
                    host: options.hostname.replace(/^\[(.*)\]$/, "$1"),
                    port,
                },
                timeout: 15000,
            }));
        } catch (e) {
            return callback(e);
        }

        if (!https) {
            return callback(null, socket);
        }

        tlsConnect({ ...options, httpSocket: socket }, callback);
    }
}

// creates a dispatcher that sends requests through the given proxy
export const createProxyAgent = (proxyUrl, { tls } = {}) => {
    if (proxyUrl === DIRECT) {
        return new Agent();
    }

    const url = validateProxyURL(proxyUrl);

    if (url.protocol in SOCKS_PROTOCOLS) {
        return new Agent({ connect: socksConnector(url.toString(), tls) });
    }

    return new ProxyAgent({ uri: url.toString(), ...(tls ? { requestTls: tls } : {}) });
}

const matchesNoProxy = (url, noProxy) => {
    if (!noProxy) return false;

    const host = url.hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
    const port = url.port || (url.protocol === "https:" ? "443" : "80");

    return noProxy.split(/[,\s]+/).filter(Boolean).some(entry => {
        entry = entry.toLowerCase();
        if (entry === "*") return true;

        const [ entryHost, entryPort ] = entry.split(/:(?=\d+$)/);
        if (entryPort && entryPort !== port) return false;

        const bare = entryHost.replace(/^\*?\./, "");
        return host === bare || host.endsWith(`.${bare}`);
    });
}

// like undici's EnvHttpProxyAgent, but also accepts socks proxies
class EnvProxyDispatcher extends Dispatcher {
    #http;
    #https;
    #direct = new Agent();
    #noProxy;

    constructor({ httpProxy, httpsProxy, noProxy }) {
        super();
        this.#http = httpProxy ? createProxyAgent(httpProxy) : this.#direct;
        this.#https = httpsProxy ? createProxyAgent(httpsProxy) : this.#http;
        this.#noProxy = noProxy;
    }

    #pick(origin) {
        const url = new URL(origin);
        if (matchesNoProxy(url, this.#noProxy)) return this.#direct;
        return url.protocol === "https:" ? this.#https : this.#http;
    }

    dispatch(options, handler) {
        return this.#pick(options.origin).dispatch(options, handler);
    }

    async close() {
        await Promise.all([this.#http, this.#https, this.#direct].map(d => d.close()));
    }

    async destroy(err) {
        await Promise.all([this.#http, this.#https, this.#direct].map(d => d.destroy(err)));
    }
}

// global dispatcher: the proxy of the current request if its service has
// its own, otherwise the general proxy settings
class ServiceProxyRouter extends Dispatcher {
    #fallback;
    #services;
    #agents;

    // services: service -> its proxies, agents: proxy -> its dispatcher
    constructor(fallback, services, agents) {
        super();
        this.#fallback = fallback;
        this.#services = services;
        this.#agents = agents;
    }

    #pick() {
        const store = serviceContext.getStore();
        const proxies = this.#services.get(store?.service);
        if (!proxies) return this.#fallback;

        // a proxy from before SERVICE_PROXIES changed isn't used anymore
        const proxy = proxies.includes(store.proxy) ? store.proxy : proxies[0];
        return this.#agents.get(proxy);
    }

    dispatch(options, handler) {
        return this.#pick().dispatch(options, handler);
    }

    async close() {
        await Promise.all([this.#fallback, ...this.#agents.values()].map(d => d.close()));
    }

    async destroy(err) {
        await Promise.all([this.#fallback, ...this.#agents.values()].map(d => d.destroy(err)));
    }
}

// "socks5://warp:1080|socks5://warp:1081" -> both
export const parseProxyList = (value) => [...new Set(
    String(value ?? "").split("|").map(proxy => proxy.trim()).filter(Boolean)
)];

// "youtube=socks5://host:1080, instagram=http://host:8080, tiktok=direct",
// several proxies of one service are separated with "|"
export const parseServiceProxies = (value, knownServices) => {
    const proxies = new Map();
    if (!value?.trim()) return proxies;

    for (const entry of value.split(/[,;\s]+/).filter(Boolean)) {
        const separator = entry.indexOf("=");
        if (separator < 1) {
            throw new Error(`invalid SERVICE_PROXIES entry: ${entry}`);
        }

        const service = entry.slice(0, separator).trim().toLowerCase();
        const proxy = entry.slice(separator + 1).trim();

        if (knownServices && !knownServices.has(service)) {
            throw new Error(`unknown service in SERVICE_PROXIES: ${service}`);
        }

        const list = parseProxyList(proxy);
        if (!list.length) {
            throw new Error(`invalid SERVICE_PROXIES entry: ${entry}`);
        }

        // "direct" is checked differently (see network.js), so a service
        // either has proxies or goes directly
        if (list.length > 1 && list.includes(DIRECT)) {
            throw new Error(`"${DIRECT}" can't be one of several proxies: ${entry}`);
        }

        for (const item of list) {
            if (item !== DIRECT) validateProxyURL(item);
        }

        proxies.set(service, list.join("|"));
    }

    return proxies;
}

const proxyEnv = (key) => process.env[key] ?? process.env[key.toLowerCase()];

// services -> their proxies
let config = { general: false, services: new Map() };

// whether requests of a service go through a proxy (in which case the
// proxy, not this server, resolves hostnames)
export const hasProxyFor = (service) => {
    const proxies = config.services.get(baseService(service));
    if (proxies !== undefined) return proxies[0] !== DIRECT;
    return config.general;
}

// how long a proxy whose ip a service blocked is used last
export const BLOCKED_FOR = 30 * 60 * 1000;

// proxy -> until when it's blocked
const blocked = new Map();
const turns = new Map();
const blockedListeners = new Set();

export const isBlocked = (proxy) => (blocked.get(proxy) ?? 0) > Date.now();

export const unblockProxy = (proxy) => blocked.delete(proxy);

// listener(proxy, service): e.g. to get the proxy a new ip (see lightwarp.js)
export const onBlockedProxy = (listener) => {
    blockedListeners.add(listener);
    return () => blockedListeners.delete(listener);
}

export const blockProxy = (proxy, service) => {
    blocked.set(proxy, Date.now() + BLOCKED_FOR);
    for (const listener of blockedListeners) {
        try {
            listener(proxy, service);
        } catch {}
    }
}

// one of a service's proxies for a request, in turns. blocked ones only
// when all are, and nothing when every proxy is in "except"
export const pickProxy = (service, except) => {
    service = baseService(service);
    const proxies = config.services.get(service);
    if (!proxies || proxies[0] === DIRECT) return;

    const left = except ? proxies.filter(proxy => !except.has(proxy)) : proxies;
    const usable = left.filter(proxy => !isBlocked(proxy));
    const choices = usable.length ? usable : left;
    if (!choices.length) return;

    const turn = turns.get(service) ?? 0;
    turns.set(service, turn + 1);
    return choices[turn % choices.length];
}

// every proxy of a service (none when it goes direct), e.g. to check each
export const proxiesOf = (service) => {
    const proxies = config.services.get(baseService(service));
    return !proxies || proxies[0] === DIRECT ? [] : [...proxies];
}

// host:port of a proxy, without its username and password, for logs
export const proxyName = (proxy) => {
    try {
        return new URL(proxy).host;
    } catch {
        return "proxy";
    }
}

// runs a request of the current service (fn) again through its other
// proxies while its answer says the proxy's ip is blocked (isBlockedAnswer),
// e.g. youtube's bot check. the proxy that worked stays the request's, for
// its tunnels. the last answer is returned when every proxy is blocked
export const retryBlocked = async (fn, isBlockedAnswer) => {
    const store = serviceContext.getStore();
    const tried = new Set();
    let answer = await fn();

    while (store?.proxy && isBlockedAnswer(answer)) {
        tried.add(store.proxy);
        blockProxy(store.proxy, store.service);

        const next = pickProxy(store.service, tried);
        if (!next) break;

        console.error(`${store.service}: ${proxyName(store.proxy)} is blocked, trying ${proxyName(next)}`);
        store.proxy = next;
        answer = await fn();
    }

    return answer;
}

// for tests: forgets blocked proxies and turns
export const resetProxyState = () => {
    blocked.clear();
    turns.clear();
}

export const buildGlobalDispatcher = ({ externalProxy, serviceProxies, knownServices }) => {
    const httpProxy = externalProxy || proxyEnv("HTTP_PROXY");
    const httpsProxy = externalProxy || proxyEnv("HTTPS_PROXY");
    const noProxy = proxyEnv("NO_PROXY");

    // undici's own agent is kept for http proxies, it's the long-tested path
    const fallback = [httpProxy, httpsProxy].some(isSocksURL)
        ? new EnvProxyDispatcher({ httpProxy, httpsProxy, noProxy })
        : new EnvHttpProxyAgent(externalProxy ? { httpProxy: externalProxy } : {});

    const services = new Map(
        [...parseServiceProxies(serviceProxies, knownServices)]
            .map(([ service, proxies ]) => [ service, parseProxyList(proxies) ])
    );

    config = {
        general: !!(httpProxy || httpsProxy),
        services,
    };

    // one dispatcher per proxy, shared by the services that use it
    const agents = new Map();
    for (const proxies of services.values()) {
        for (const proxy of proxies) {
            if (!agents.has(proxy)) agents.set(proxy, createProxyAgent(proxy));
        }
    }

    return new ServiceProxyRouter(fallback, services, agents);
}
