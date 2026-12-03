# fetchr api instance environment variables
you can customize your processing instance's behavior using these environment variables. all of them but `API_URL` are optional.
this document is not final and will expand over time. feel free to improve it!

### general vars
| name                   | default | value example                         |
|:-----------------------|:--------|:--------------------------------------|
| API_URL                |         | `https://api.url.example/`            |
| API_PORT               | `9000`  | `1337`                                |
| COOKIE_PATH            |         | `/cookies.json`                       |
| PROCESSING_PRIORITY    |         | `10`                                  |
| API_INSTANCE_COUNT     |         | `6`                                   |
| API_REDIS_URL          |         | `redis://localhost:6379`              |
| DISABLED_SERVICES      |         | `bilibili,youtube`                    |
| ENABLE_GENERIC_EXTRACTOR |       | `1`                                   |
| YTDLP_URL              |         | `http://ytdlp:4417/`                  |
| YTDLP_FALLBACK         | `1`     | `0`                                   |
| FORCE_LOCAL_PROCESSING | `never` | `always`                              |
| API_ENV_FILE           |         | `/.env`                               |

[*view details*](#general)

### networking vars
| name                | default   | value example                         |
|:--------------------|:----------|:--------------------------------------|
| API_LISTEN_ADDRESS  | `0.0.0.0` | `127.0.0.1`                           |
| FREEBIND_CIDR       |           | `2001:db8::/32`                       |
| SERVICE_PROXIES     |           | `youtube=socks5://10.0.0.3:1080`      |
| LIGHTWARP_API_URL   |           | `http://warp:9090/`                   |
| LIGHTWARP_API_TOKEN |           | `a-long-random-token`                 |

#### undici proxy vars
| name        | value example                         |
|:------------|:--------------------------------------|
| HTTP_PROXY  | `http://user:password@10.0.0.1:1337/` |
| HTTPS_PROXY | `socks5://user:password@10.0.0.2:1080` |
| NO_PROXY    | `localhost`                           |

[*view details*](#networking)

### limit vars
| name                     | default | value example |
|:-------------------------|:--------|:--------------|
| DURATION_LIMIT           | `10800` | `18000`       |
| TUNNEL_LIFESPAN          | `90`    | `120`         |
| RATELIMIT_WINDOW         | `60`    | `120`         |
| RATELIMIT_MAX            | `20`    | `30`          |
| SESSION_RATELIMIT_WINDOW | `60`    | `60`          |
| SESSION_RATELIMIT_MAX    | `10`    | `10`          |
| TUNNEL_RATELIMIT_WINDOW  | `60`    | `60`          |
| TUNNEL_RATELIMIT_MAX     | `40`    | `10`          |

[*view details*](#limits)

### security vars
| name              | default | value example                         |
|:------------------|:--------|:--------------------------------------|
| CORS_WILDCARD     | `1`     | `0`                                   |
| CORS_URL          |         | `https://web.url.example`             |
| TURNSTILE_SITEKEY |         | `1x00000000000000000000BB`            |
| TURNSTILE_SECRET  |         | `1x0000000000000000000000000000000AA` |
| JWT_SECRET        |         | see [details](#security)              |
| JWT_EXPIRY        | `120`   | `240`                                 |
| API_KEY_URL       |         | `file://keys.json`                    |
| API_AUTH_REQUIRED |         | `1`                                   |

[*view details*](#security)

### service-specific vars
| name                             | value example            |
|:---------------------------------|:-------------------------|
| CUSTOM_INNERTUBE_CLIENT          | `IOS`                    |
| YOUTUBE_SESSION_SERVER           | `http://localhost:4416/` |
| YOUTUBE_SESSION_INNERTUBE_CLIENT | `WEB_EMBEDDED`           |
| YOUTUBE_ALLOW_BETTER_AUDIO       | `1`                      |
| ENABLE_DEPRECATED_YOUTUBE_HLS    | `key`                    |
| YOUTUBE_PLAYER_ID                | `abcdefff`               |

[*view details*](#service-specific)

## general
[*jump to the table*](#general-vars)

### API_URL
> [!NOTE]
> API_URL is required to run the API instance.

the URL from which your instance will be accessible. can be external or internal, but it must be a valid URL or else tunnels will not work.

the value is a URL.

### API_PORT
port from which the API server will be accessible.

the value is a number from 1024 to 65535.

### COOKIE_PATH
path to the `cookies.json` file relative to the current working directory of your fetchr instance (usually the main (src/api) folder).

### PROCESSING_PRIORITY
`nice` value for ffmpeg subprocesses. available only on unix systems.

note: the higher the nice value, the lower the priority. you can [read more about nice here](https://en.wikipedia.org/wiki/Nice_(Unix)).

the value is a number.

### API_INSTANCE_COUNT
supported only on linux and node.js `>=23.1.0`. when configured, fetchr will spawn multiple sub-instances amongst which requests will be balanced. `API_REDIS_URL` is required to use this option.

the value is a number.

### API_REDIS_URL
when configured, fetchr will use this redis instance for tunnel cache. required when `API_INSTANCE_COUNT` is more than 1, because else sub-instance wouldn't be able to share cache.

the value is a URL.

### DISABLED_SERVICES
comma-separated list which disables certain services from being used.

the value is a string of fetchr-supported services.

### ENABLE_GENERIC_EXTRACTOR
when set to `1`, links from sites that don't have a dedicated service are handled by the generic extractor. it looks for media on the page (schema.org `VideoObject`, `og:video`, `<video>`/`<audio>` tags and direct links to media files), and also accepts direct links to media files and hls playlists. disabled by default.

**security:** this makes your instance request urls provided by users. every request (including redirects, hls playlists and their segments) is checked, and only `http`/`https` on ports 80 and 443 to public ip addresses is allowed. loopback, private networks, link-local addresses (such as cloud metadata endpoints) and other reserved ranges are refused. if your instance uses a proxy, the proxy resolves hostnames, so make sure it doesn't allow access to internal networks either.

api keys with an `allowedServices` list need `generic` in it to use the generic extractor.

### YTDLP_URL
the address of a yt-dlp container (the `ytdlp` target of the dockerfile, `ghcr.io/iprodev/fetchr-ytdlp`), with a trailing slash. links from sites without a dedicated service are looked up with yt-dlp first, when it has an extractor for the site (it knows about 1800). links it doesn't know go to the generic extractor (if `ENABLE_GENERIC_EXTRACTOR` is `1`), otherwise they're an invalid link.

when one of fetchr's own services fails (an error other than a too long video, a live stream or paid content), or doesn't recognize a link of its site, the link is looked up with yt-dlp too. when yt-dlp can't help either, the service's own error is shown. `YTDLP_FALLBACK=0` turns this off.

yt-dlp only says where the files are: they're downloaded through fetchr's tunnels as untrusted urls, with the same checks as the generic extractor. files of a service's link go the way the service's requests go: the container is told the service and uses its proxy from `SERVICE_PROXIES` (it needs the same value), and the tunnels use it too, so files that only work for the address that asked for them (like youtube's) work. youtube's files are read in chunks, like fetchr's own. formats are picked by `videoQuality`, separate video and audio are joined, and albums with videos and pictures become a picker.

the container itself:
- refuses links and connections (redirects included) to anything but public addresses, and never uses yt-dlp's own generic extractor.
- runs each lookup in its own process, `YTDLP_WORKERS` (default `2`) at a time, for at most `YTDLP_TIMEOUT` seconds (default `30`).
- updates yt-dlp by itself every `YTDLP_UPDATE_HOURS` hours (default `24`, `0` turns it off), and restarts to use the new version.
- `YTDLP_DISABLED_EXTRACTORS`: yt-dlp extractors that are never used, comma-separated (e.g. `bandcamp,imgur`).
- `SERVICE_PROXIES`: the same as the api's. links of a service with a proxy are looked up through it, and only these proxies (and `YTDLP_PROXY`) may be reached on a non-public address. when a service has several, the api says which one its request uses, so the files work for its tunnels.
- `YTDLP_PROXY`: a proxy for the other links. some sites only give files to the address that asked for them, so if the api downloads `generic` media through a proxy, yt-dlp should use the same one.
- youtube needs a javascript runtime for yt-dlp: the image has deno.

it has no authentication, so don't publish its port: only the api should reach it. see `deploy/docker-compose.yml`, where it's also on its own network.

### FORCE_LOCAL_PROCESSING
the value is a string: `never` (default), `session`, or `always`:
- when the var is not defined or set to `never`, all requests will be able to set a preference via `localProcessing` in POST requests.
- when set to `session`, only requests from session (Bearer token) clients will be forced to use on-device processing.
- when set to `always`, all requests will be forced to use on-device processing, no matter the preference.

### API_ENV_FILE
the URL or local path to a `key=value`-style environment variable file. this is used for dynamically reloading environment variables. **not all environment variables are able to be updated by this.** (e.g. the ratelimiters are instantiated when starting fetchr, and cannot be changed)

## networking
[*jump to the table*](#networking-vars)

### API_LISTEN_ADDRESS
defines the local address for the api instance. if you are using a docker container, you usually don't need to configure this.

the value is a local IP address.

### HTTP_PROXY, HTTPS_PROXY, NO_PROXY
URL of the proxy used for external requests. if some fetchr functionality breaks when using a proxy, please [make a new issue](https://github.com/iprodev/fetchr/issues) about it!

supported proxy types:
- `http://` and `https://`: regular http proxies (passed to undici's [`EnvHttpProxyAgent`](https://undici.nodejs.org/#/docs/api/EnvHttpProxyAgent)).
- `socks5://` (also `socks://` and `socks5h://`) and `socks4://` (also `socks4a://`): socks proxies. hostnames are resolved by the proxy, so dns requests don't leak from your server. the default port is `1080`.

credentials go in the URL (`socks5://user:password@host:1080`). special characters in them must be [url-encoded](https://developer.mozilla.org/en-US/docs/Glossary/Percent-encoding), for example `p@ss` becomes `p%40ss`.

when `HTTP_PROXY` and `HTTPS_PROXY` are both set, `HTTP_PROXY` is used for http requests and `HTTPS_PROXY` is used for https requests. if only `HTTP_PROXY` is set, it's used for both. if only `HTTPS_PROXY` is set, it's only used for https requests (almost every request fetchr makes is https).

`NO_PROXY` is a comma or space-separated list of hostnames that should not be proxied. the list may contain leading wildcard characters (`*`), and entries may end with a port (`example.com:8080`). if `NO_PROXY` is set to `"*"`, the proxy is bypassed for all requests.

to use a proxy only for some services, see [`SERVICE_PROXIES`](#service_proxies).

the value is a string:
- `HTTP_PROXY`/`HTTPS_PROXY`: URL. fetchr refuses to start if it's not a valid proxy URL.
- `NO_PROXY`: comma or space-separated list of hostnames.

### SERVICE_PROXIES
proxies for specific services. useful when only some services block your server's ip address (for example youtube or instagram blocking datacenter ips), so that other services keep using a direct connection (or the general proxy).

the value is a list of `service=proxy` entries, separated by commas, semicolons, spaces or new lines:
```
SERVICE_PROXIES="youtube=socks5://user:password@10.0.0.3:1080, instagram=http://10.0.0.4:8080, tiktok=direct"
```

- `service` is a service name as it's used in [`DISABLED_SERVICES`](#disabled_services) (`youtube`, `instagram`, `bsky`, ...), or `generic` for the generic extractor.
- `proxy` is a proxy URL of any type supported by [`HTTP_PROXY`](#http_proxy-https_proxy-no_proxy) (`http`, `https`, `socks4`, `socks5`), or `direct` to make the service skip the general proxy and connect directly.

the proxy is used for every request of the service: while extracting media info, and while tunneling or remuxing the media itself. services that aren't in the list use `HTTP_PROXY`/`HTTPS_PROXY` (if set), or a direct connection. `NO_PROXY` only applies to the general proxy.

a service can have several proxies, separated with `|` (no spaces), e.g. the tunnels of [lightwarp](https://github.com/iprodev/LightWarp), each with its own warp account and ip:
```
SERVICE_PROXIES="youtube=socks5://warp:1080|socks5://warp:1081|socks5://warp:1082|socks5://warp:1083"
```
- each request uses one of them, in turns, for everything: the lookup and the tunnels of its files (files like youtube's only work for the ip that asked for them). don't use a rotating proxy port for such services, for the same reason.
- when youtube blocks the ip of a proxy (its bot check, `error.api.youtube.login`), the request is made again through the next one before the error is shown, and the blocked proxy is used last for 30 minutes.
- `direct` can't be one of several proxies.
- with [`LIGHTWARP_API_URL`](#lightwarp_api_url-lightwarp_api_token), a blocked warp tunnel gets a new account (a new ip) by itself.

fetchr refuses to start if an entry is invalid or names an unknown service. `SERVICE_PROXIES` can't be used together with [`FREEBIND_CIDR`](#freebind_cidr).

**security:** when the generic extractor uses a proxy (through `SERVICE_PROXIES` or the general proxy), the proxy resolves hostnames, so make sure it doesn't allow access to your internal networks.

### LIGHTWARP_API_URL, LIGHTWARP_API_TOKEN
the api of [lightwarp](https://github.com/iprodev/LightWarp) (its `api.listen`, e.g. `http://warp:9090/`) and its token (`api.token`). when a service blocks the ip of one of lightwarp's tunnels in `SERVICE_PROXIES` (a proxy on the same host as this url), lightwarp is asked for a new warp account for that tunnel, which comes with a new ip: `POST /api/slots/{n}/replace`, at most once per tunnel every 15 minutes. the tunnel is the one whose socks5 port is the proxy's.

both are needed: lightwarp is never asked without a token. don't make lightwarp's api reachable from anywhere but fetchr's own network. `deploy/` sets all of this up (see `deploy/lightwarp.yaml`).

### API_EXTERNAL_PROXY (deprecated)
> [!WARNING]
> this env variable is deprecated and will be removed in a future release. please update your configuration to use `HTTP_PROXY` or `HTTPS_PROXY`, as mentioned above.

URL of the proxy used for external requests. supports the same proxy types as `HTTP_PROXY`, and is used for both http and https requests.

the value is a URL.

### FREEBIND_CIDR
IPv6 prefix used for randomly assigning addresses to fetchr requests. available only on linux systems.

setting a `FREEBIND_CIDR` allows fetchr to pick a random IP for every download and use it for all requests it makes for that particular download.

to use freebind in fetchr, you need to follow its [setup instructions](https://github.com/imputnet/freebind.js?tab=readme-ov-file#setup) first.

if you want to use this option and run fetchr in a docker container, you also need to set the `API_LISTEN_ADDRESS` env variable to `127.0.0.1` and set `network_mode` for the container to `host`.

the value is an IPv6 range.

## limits
[*jump to the table*](#limit-vars)

### DURATION_LIMIT
media duration limit, in **seconds**

the value is a number.

### TUNNEL_LIFESPAN
the duration for which tunnel info is stored in ram, **in seconds**.

it's recommended to keep this value either default or as low as possible to preserve efficiency and user privacy.

the value is a number.

### RATELIMIT_WINDOW
rate limit time window for api requests, but not session requests, in **seconds**.

the value is a number.

### RATELIMIT_MAX
amount of api requests to be allowed within the time window of `RATELIMIT_WINDOW`.

the value is a number.

### SESSION_RATELIMIT_WINDOW
rate limit time window for session creation requests, in **seconds**.

the value is a number.

### SESSION_RATELIMIT_MAX
amount of session requests to be allowed within the time window of `SESSION_RATELIMIT_WINDOW`.

the value is a number.

### TUNNEL_RATELIMIT_WINDOW
rate limit time window for tunnel (proxy/stream) requests, in **seconds**.

the value is a number.

### TUNNEL_RATELIMIT_MAX
amount of tunnel requests to be allowed within the time window of `TUNNEL_RATELIMIT_WINDOW`.

the value is a number.

## security
[*jump to the table*](#security-vars)

> [!NOTE]
> in order to enable turnstile bot protection, `TURNSTILE_SITEKEY`, `TURNSTILE_SECRET`, and `JWT_SECRET` must be set. all three at once.

### CORS_WILDCARD
defines whether cross-origin resource sharing is enabled. when enabled, your instance will be accessible from foreign web pages.

the value is a number, either `0` or `1`.

### CORS_URL
configures the [cross-origin resource sharing origin](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Allow-Origin). your instance will be available only from this URL if `CORS_WILDCARD` is set to `0`.

the value is a URL.

### TURNSTILE_SITEKEY
[cloudflare turnstile](https://www.cloudflare.com/products/turnstile/) sitekey used by the web client to request & solve a challenge to prove that the user is not a bot.

the value is a specific key.

### TURNSTILE_SECRET
[cloudflare turnstile](https://www.cloudflare.com/products/turnstile/) secret used by the processing instance to verify that the client solved the challenge successfully.

the value is a specific key.

### JWT_SECRET
the secret used for issuing JWT tokens for request authentication. the value must be a random, secure, and long string (over 16 characters).

the value is a specific key.

### JWT_EXPIRY
the duration of how long a fetchr-issued JWT token will remain valid, in seconds.

the value is a number.

### API_KEY_URL
the URL to the the external or local key database. for local files you have to specify a local path using the `file://` protocol.

see [the api key section](/docs/protect-an-instance.md#api-key-file-format) in the "how to protect your fetchr instance" document for more details.

the value is a URL.

### API_AUTH_REQUIRED
when set to `1`, the user always needs to be authenticated in some way before they can access the API (either via an api key or via turnstile, if enabled).

the value is a number, either `0` or `1`.

## service-specific
[*jump to the table*](#service-specific-vars)

### CUSTOM_INNERTUBE_CLIENT
innertube client that will be used instead of the default one.

the value is a string.

### YOUTUBE_SESSION_SERVER
URL to an instance of [bgutil's po token provider](https://github.com/Brainicism/bgutil-ytdlp-pot-provider) (`brainicism/bgutil-ytdlp-pot-provider`, port 4416). used for automatically pulling `poToken` & `visitor_data` for youtube. can be local or remote.

po tokens are bound to the ip address they're made from, so the provider must reach youtube from the same address as the api (e.g. through the same proxy, see `ALL_PROXY` in its docs).

the older [yt-session-generator](https://github.com/imputnet/yt-session-generator) isn't supported anymore: it has a different api.

the value is a URL.

### YOUTUBE_SESSION_INNERTUBE_CLIENT
innertube client that's compatible with botguard's (web) `poToken` and `visitor_data`.

the value is a string.

### YOUTUBE_PLAYER_ID
a comma-separated-list of player IDs to use for youtube fetching.
if defined, fetchr chooses one of them at each client initialization, otherwise
defaults to the current latest player ID.

the value is a string.

### YOUTUBE_ALLOW_BETTER_AUDIO
when set to `1`, fetchr will try to use higher quality audio if user requests it via `youtubeBetterAudio`. will negatively impact the rate limit of a secondary youtube client with a session.

the value is a number, either `0` or `1`.

### ENABLE_DEPRECATED_YOUTUBE_HLS
the value is a string: `never` (default), `key`, or `always`:
- when the var is not defined or set to `never`, `youtubeHLS` in POST requests will be ignored.
- when set to `key`, only requests from api-key clients will be able to use `youtubeHLS` in POST requests.
- when set to `always`, all requests will be able to use `youtubeHLS` in POST requests.
