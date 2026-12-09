// checks youtube through each of its proxies (lightwarp's warp tunnels),
// for deploy/monitor.sh. one line per proxy:
//
//   warp:1080 ok 200000 bytes
//   warp:1081 blocked googlevideo 403
//   warp:1082 fail fetch.fail
//
//   node src/util/youtube-tunnels.js [video id]
//
// "blocked" is fixed by a new ip (lightwarp replace), "fail" isn't. the
// api's own log lines go to stderr. see processing/helpers/youtube-tunnels.js

import { setGlobalDispatcher } from "undici";

import { env } from "../config.js";
import { buildGlobalDispatcher, proxiesOf, proxyName } from "../misc/proxy.js";
import { checkTunnel } from "../processing/helpers/youtube-tunnels.js";

// a short, old video that's unlikely to disappear ("me at the zoo")
const id = process.argv[2] || "jNQXAC9IVRw";
if (!/^[\w-]{11}$/.test(id)) {
    console.error("usage: node src/util/youtube-tunnels.js [youtube video id]");
    process.exit(2);
}

setGlobalDispatcher(
    buildGlobalDispatcher({
        externalProxy: env.externalProxy,
        serviceProxies: env.serviceProxies,
        knownServices: new Set([...env.allServices, "generic"]),
    })
);

const proxies = proxiesOf("youtube");
if (!proxies.length) {
    console.error("youtube has no proxies (SERVICE_PROXIES)");
    process.exit(2);
}

for (const proxy of proxies) {
    const [status, details] = await checkTunnel(proxy, id);
    // without the proxy's username and password
    console.log(`${proxyName(proxy)} ${status} ${details}`);
}

process.exit(0);
