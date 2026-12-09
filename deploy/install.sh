#!/usr/bin/env bash
# installs or updates fetchr on this server, next to whatever already runs here.
#
#   sudo ./install.sh          install, or update an existing installation
#
# a release's website and docker images are built by github in the minutes
# after it's published. this waits until they're there, so an update never
# installs the previous version's images (RELEASE_WAIT=0 doesn't wait).
#
# what it does, and what it doesn't:
# - fetchr runs in docker containers in /opt/fetchr. the api only listens on
#   127.0.0.1, warp and the youtube session generator aren't reachable at all.
# - nginx gets two new files (fetchr-web.conf, fetchr-api.conf). existing
#   nginx configs are never changed. if the new config doesn't pass
#   `nginx -t`, it's removed again and nginx isn't reloaded.
# - the web app goes to /var/www/fetchr.
# - nothing is installed without asking first.

set -Eeuo pipefail

REPO="iprodev/fetchr"
INSTALL_DIR="${INSTALL_DIR:-/opt/fetchr}"
WEB_ROOT="/var/www/fetchr"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
ok()   { printf '  \033[32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
die()  { printf '\n\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# questions are read from the terminal. without one, defaults are used
# and anything that needs a "yes" is skipped.
ask() {
    # ask "question" default -> answer
    local answer=""
    { read -r -p "  $1 [$2]: " answer < /dev/tty; } 2> /dev/null || true
    printf '%s' "${answer:-$2}"
}

confirm() {
    local answer=""
    { read -r -p "  $1 [y/N]: " answer < /dev/tty; } 2> /dev/null || true
    [[ "$answer" =~ ^[Yy]$ ]]
}

env_get() {
    # value of a key in .env, empty if missing
    [[ -f "$INSTALL_DIR/.env" ]] || return 0
    grep -E "^$1=" "$INSTALL_DIR/.env" | tail -n1 | cut -d= -f2- || true
}

env_set() {
    local key="$1" value="$2" file="$INSTALL_DIR/.env"
    if grep -qE "^$key=" "$file"; then
        # values are written with a temporary file, no sed escaping issues
        awk -v k="$key" -v v="$value" 'BEGIN { FS = OFS = "=" } $1 == k { print k "=" v; next } { print }' "$file" > "$file.tmp"
        cat "$file.tmp" > "$file" && rm -f "$file.tmp"
    else
        printf '%s=%s\n' "$key" "$value" >> "$file"
    fi
}

lightwarp_set() {
    # lightwarp_set section key value: sets "  key: value" in a top-level
    # section of lightwarp.yaml (added when it's missing), the rest of the
    # file stays as it is
    local section="$1" key="$2" value="$3" file="$INSTALL_DIR/lightwarp.yaml"
    awk -v s="$section" -v k="$key" -v v="$value" '
        function set() { print "  " k ": " v; done = 1 }
        /^[^[:space:]#]/ {
            if (in_section && !done) set()
            in_section = ($0 ~ "^" s ":")
        }
        in_section && $0 ~ "^[[:space:]]+" k ":" { if (!done) set(); next }
        { print }
        END {
            if (!done && !in_section) print s ":"
            if (!done) set()
        }
    ' "$file" > "$file.tmp"
    cat "$file.tmp" > "$file" && rm -f "$file.tmp"
}

[[ $EUID -eq 0 ]] || die "run this script with sudo: sudo ./install.sh"

bold "fetchr installer"
echo

# ---------------------------------------------------------------- checks
bold "1. checking the server"

command -v curl > /dev/null || die "curl is missing: apt install curl"

if ! command -v docker > /dev/null; then
    warn "docker isn't installed."
    if confirm "install docker with its official script (get.docker.com)?"; then
        curl -fsSL https://get.docker.com | sh
    else
        die "docker is needed. install it and run this script again."
    fi
fi
docker compose version > /dev/null 2>&1 || die "docker compose is missing: apt install docker-compose-plugin"
ok "docker $(docker version --format '{{.Server.Version}}' 2>/dev/null || echo '?')"

if ! command -v nginx > /dev/null; then
    warn "nginx isn't installed."
    if confirm "install nginx with apt?"; then
        apt-get update && apt-get install -y nginx
    else
        die "nginx is needed. install it and run this script again."
    fi
fi
nginx -t > /dev/null 2>&1 || die "the current nginx config has errors (nginx -t). fix them first, this script won't touch a broken config."
ok "nginx, current config is valid"

# ---------------------------------------------------------------- settings
echo
bold "2. settings"

mkdir -p "$INSTALL_DIR"
chmod 700 "$INSTALL_DIR"
if [[ ! -f "$INSTALL_DIR/.env" ]]; then
    cp "$SCRIPT_DIR/.env.example" "$INSTALL_DIR/.env"
    chmod 600 "$INSTALL_DIR/.env"
    FIRST_INSTALL=1
else
    FIRST_INSTALL=0
    ok "using the existing settings in $INSTALL_DIR/.env"
fi

WEB_DOMAIN="$(env_get WEB_DOMAIN)"
API_DOMAIN="$(env_get API_DOMAIN)"
API_PORT="$(env_get API_PORT)"

if [[ $FIRST_INSTALL -eq 1 ]]; then
    WEB_DOMAIN="$(ask "domain of the website" "${WEB_DOMAIN:-fetchr.download}")"
    API_DOMAIN="$(ask "domain of the api" "api.$WEB_DOMAIN")"
fi

domain_re='^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'
[[ "$WEB_DOMAIN" =~ $domain_re && "$API_DOMAIN" =~ $domain_re ]] || die "invalid domain: $WEB_DOMAIN / $API_DOMAIN"
[[ "$WEB_DOMAIN" != "$API_DOMAIN" ]] || die "the website and the api need different domains"

# a free local port for the api
API_PORT="${API_PORT:-9000}"
port_used() { ss -Hltn "sport = :$1" 2>/dev/null | grep -q .; }
# (when updating, the port is taken by fetchr's own api)
if port_used "$API_PORT" && [[ -z "$(docker compose -f "$INSTALL_DIR/docker-compose.yml" ps -q api 2>/dev/null)" ]]; then
    for candidate in $(seq 9001 9099); do
        if ! port_used "$candidate"; then API_PORT="$candidate"; break; fi
    done
    warn "port 9000 is taken, the api will use 127.0.0.1:$API_PORT"
fi

# the domains must not be used by another site on this server
domain_in_use() {
    # exact match against server_name entries of nginx configs other than fetchr's
    nginx -T 2>/dev/null | awk -v domain="$1" '
        /^# configuration file / { file = $4 }
        $1 == "server_name" && file !~ /fetchr-(web|api)\.conf/ {
            for (i = 2; i <= NF; i++) {
                name = $i
                sub(/;$/, "", name)
                if (name == domain) found = 1
            }
        }
        END { exit !found }'
}
for domain in "$WEB_DOMAIN" "$API_DOMAIN"; do
    if domain_in_use "$domain"; then
        die "$domain is already used by another nginx site on this server. choose another domain."
    fi
done

env_set WEB_DOMAIN "$WEB_DOMAIN"
env_set API_DOMAIN "$API_DOMAIN"
env_set API_PORT "$API_PORT"

# api key of the telegram bot
if [[ ! -f "$INSTALL_DIR/keys.json" ]]; then
    BOT_API_KEY="$(cat /proc/sys/kernel/random/uuid)"
    printf '{\n    "%s": {\n        "name": "telegram bot",\n        "limit": "unlimited"\n    }\n}\n' "$BOT_API_KEY" > "$INSTALL_DIR/keys.json"
    env_set BOT_API_KEY "$BOT_API_KEY"
fi
# the api runs as an unprivileged user and only needs to read it
chmod 644 "$INSTALL_DIR/keys.json"

# cookies of accounts, empty until one is added with cookie.sh. the api
# (uid 1000) reads them and writes updated ones back.
mkdir -p "$INSTALL_DIR/cookies"
[[ -f "$INSTALL_DIR/cookies/cookies.json" ]] || printf '{}\n' > "$INSTALL_DIR/cookies/cookies.json"
chown -R 1000:1000 "$INSTALL_DIR/cookies"
chmod 700 "$INSTALL_DIR/cookies"
chmod 600 "$INSTALL_DIR/cookies/cookies.json"

if [[ $FIRST_INSTALL -eq 1 ]] && confirm "set up the telegram bot now? (it can be done later too)"; then
    BOT_TOKEN="$(ask "bot token from @BotFather" "")"
    if [[ "$BOT_TOKEN" =~ ^[0-9]+:[A-Za-z0-9_-]+$ ]]; then
        env_set BOT_TOKEN "$BOT_TOKEN"
        env_set COMPOSE_PROFILES "bot"
        admin_id="$(ask "your numeric telegram id, for the admin panel (find it with @userinfobot)" "")"
        [[ "$admin_id" =~ ^[0-9]+$ ]] && env_set BOT_ADMIN_IDS "$admin_id"
    else
        warn "that doesn't look like a bot token, skipping the bot"
    fi
fi

# a local telegram bot api server lets the bot send files up to 2000 MB
# instead of 50 MB. asked once, when the bot is set up.
if [[ -n "$(env_get BOT_TOKEN)" && -z "$(env_get TELEGRAM_API_URL)" && "$(env_get LOCAL_BOT_API)" != "no" ]]; then
    echo
    info "the bot can send files up to 50 MB. with a local bot api server, up to 2000 MB."
    info "it needs an api_id and api_hash from https://my.telegram.org (\"API development tools\")."
    if confirm "set up the local bot api server now?"; then
        api_id="$(ask "api_id" "")"
        api_hash="$(ask "api_hash" "")"

        if [[ "$api_id" =~ ^[0-9]+$ && "$api_hash" =~ ^[0-9a-f]{32}$ ]]; then
            env_set TELEGRAM_API_ID "$api_id"
            env_set TELEGRAM_API_HASH "$api_hash"
            env_set TELEGRAM_API_URL "http://telegram-bot-api:8081"
            env_set COMPOSE_PROFILES "bot,bot-api-server"

            # a bot has to log out of telegram's own servers once before a
            # local server can use it (it can't log back in there for 10 minutes)
            if curl -s --max-time 20 "https://api.telegram.org/bot$(env_get BOT_TOKEN)/logOut" | grep -q '"ok":true'; then
                ok "the bot logged out of telegram's servers, the local server takes over"
            else
                warn "couldn't log the bot out of telegram's servers (maybe it already was). if the bot doesn't answer, open https://api.telegram.org/bot<token>/logOut once."
            fi
            ok "local bot api server: files up to 2000 MB"
        else
            warn "the api_id must be a number and the api_hash 32 characters (0-9, a-f), skipping"
        fi
    else
        env_set LOCAL_BOT_API "no"
        info "skipped, the limit stays at 50 MB. to set it up later, remove LOCAL_BOT_API=no from .env and run this script again."
    fi
fi

cp "$SCRIPT_DIR/docker-compose.yml" "$INSTALL_DIR/docker-compose.yml"

# settings of warp (lightwarp). copied once, so changes made there are kept
if [[ ! -f "$INSTALL_DIR/lightwarp.yaml" ]]; then
    cp "$SCRIPT_DIR/lightwarp.yaml" "$INSTALL_DIR/lightwarp.yaml"
fi
chmod 600 "$INSTALL_DIR/lightwarp.yaml"

lightwarp_before="$(cksum < "$INSTALL_DIR/lightwarp.yaml")"

# a warp+ key in .env is used for the accounts lightwarp registers from now on
warp_license="$(env_get WARP_LICENSE_KEY)"
if [[ "$warp_license" =~ ^[A-Za-z0-9-]+$ ]]; then
    lightwarp_set warp license "\"$warp_license\""
elif [[ -n "$warp_license" ]]; then
    warn "WARP_LICENSE_KEY in .env doesn't look like a warp+ key, it isn't used"
fi

# lightwarp's api: the api asks it for a new warp account (a new ip) when
# youtube blocks a tunnel. only the containers reach it, and only with a token
lightwarp_token="$(env_get LIGHTWARP_API_TOKEN)"
if [[ ! "$lightwarp_token" =~ ^[A-Za-z0-9_-]{24,}$ ]]; then
    lightwarp_token="$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')"
    env_set LIGHTWARP_API_TOKEN "$lightwarp_token"
fi
lightwarp_set api listen '"0.0.0.0:9090"'
lightwarp_set api token "\"$lightwarp_token\""

# lightwarp reads its settings when it starts
lightwarp_changed=0
[[ "$(cksum < "$INSTALL_DIR/lightwarp.yaml")" == "$lightwarp_before" ]] || lightwarp_changed=1

# warp has 4 tunnels now, each with its own ip: youtube uses all of them.
# only the old default is changed, a value of your own stays
if [[ "$(env_get SERVICE_PROXIES)" == "youtube=socks5://warp:1080" ]]; then
    env_set SERVICE_PROXIES "youtube=socks5://warp:1080|socks5://warp:1081|socks5://warp:1082|socks5://warp:1083"
    ok "youtube goes through all 4 warp tunnels now (SERVICE_PROXIES in .env)"
fi

mkdir -p "$INSTALL_DIR/warp-data" "$INSTALL_DIR/bot-data"
# the bot runs as an unprivileged user (uid 1000) and keeps its database here
chown 1000:1000 "$INSTALL_DIR/bot-data"
ok "settings saved in $INSTALL_DIR"

# ---------------------------------------------------------------- release
# github builds a release's website and docker images after it's published,
# which takes a few minutes. updating in between would install the previous
# version's images, so this waits until everything of the release is there.

# seconds to wait at most, 0 doesn't wait
RELEASE_WAIT="${RELEASE_WAIT:-1800}"
RELEASE_VERSION=""

# the version of the latest release (e.g. 1.3.1), nothing if github can't be
# asked. the website's download link redirects to the latest release's
# (without github's api and its limits)
latest_release() {
    curl -sSI --max-time 20 "https://github.com/$REPO/releases/latest/download/fetchr-web.tar.gz" 2>/dev/null \
        | tr -d '\r' | grep -i '^location:' | grep -o '/releases/download/v[^/[:space:]]*/' \
        | sed -E 's#/releases/download/v##; s#/$##' || true
}

# the digest of an image's tag on ghcr.io, nothing if it isn't there (yet)
image_digest() {
    local path="$1" tag="$2" token
    token="$(curl -fsS --max-time 20 "https://ghcr.io/token?scope=repository:$path:pull" 2>/dev/null \
        | sed -E 's/.*"token"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/' || true)"
    [[ -n "$token" ]] || return 0
    curl -fsSI --max-time 20 -H "Authorization: Bearer $token" \
        -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json" \
        "https://ghcr.io/v2/$path/manifests/$tag" 2>/dev/null \
        | tr -d '\r' | grep -i '^docker-content-digest:' | awk '{ print $2 }' || true
}

# what isn't there yet of a release: its website, and the images whose tag
# in docker-compose.yml (FETCHR_VERSION, 1 by default) doesn't point to it yet
release_missing() {
    local version="$1" major="${1%%.*}" image path tag want got missing=()

    if [[ -z "${WEB_ARCHIVE:-}" ]] && ! curl -fsIL --max-time 20 -o /dev/null \
            "https://github.com/$REPO/releases/download/v$version/fetchr-web.tar.gz" 2>/dev/null; then
        missing+=("website")
    fi

    for image in $(cd "$INSTALL_DIR" && docker compose config --images 2>/dev/null | grep "^ghcr.io/${REPO%%/*}/" | sort -u || true); do
        path="${image#ghcr.io/}"
        tag="latest"
        if [[ "$path" == *:* ]]; then
            tag="${path##*:}"
            path="${path%:*}"
        fi
        # an older version pinned with FETCHR_VERSION isn't waited for
        [[ "$tag" == "latest" || "$tag" == "$major" || "$tag" == "$version" ]] || continue

        want="$(image_digest "$path" "$version")"
        got="$(image_digest "$path" "$tag")"
        [[ -n "$want" && "$want" == "$got" ]] || missing+=("${path##*/}")
    done

    echo "${missing[*]}"
}

wait_for_release() {
    local version missing waited=0
    [[ "$RELEASE_WAIT" =~ ^[0-9]+$ ]] && (( RELEASE_WAIT > 0 )) || return 0

    version="$(latest_release)"
    if [[ -z "$version" ]]; then
        warn "couldn't ask github for the latest release, so this doesn't wait for it"
        return 0
    fi

    missing="$(release_missing "$version")"
    if [[ -n "$missing" ]]; then
        info "v$version was released moments ago and github is still building it ($missing)."
        info "waiting until it's done, usually a few minutes..."
    fi

    while [[ -n "$missing" ]]; do
        if (( waited >= RELEASE_WAIT )); then
            die "v$version still isn't ready after $(( (waited + 59) / 60 )) minutes ($missing). check https://github.com/$REPO/actions and run this again when the \"build release\" workflow is done (RELEASE_WAIT=0 ./install.sh doesn't wait)"
        fi
        sleep 20
        waited=$(( waited + 20 ))
        missing="$(release_missing "$version")"
        if [[ -n "$missing" ]] && (( waited % 60 == 0 )); then
            info "still building after $(( waited / 60 )) min: $missing"
        fi
    done

    RELEASE_VERSION="$version"
    ok "v$version is ready"
}

# ---------------------------------------------------------------- web app
echo
bold "3. website files"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

wait_for_release

if [[ -n "${WEB_ARCHIVE:-}" ]]; then
    cp "$WEB_ARCHIVE" "$tmp/web.tar.gz"
else
    # the website of the release the images are from
    web_url="https://github.com/$REPO/releases/latest/download/fetchr-web.tar.gz"
    [[ -n "$RELEASE_VERSION" ]] && web_url="https://github.com/$REPO/releases/download/v$RELEASE_VERSION/fetchr-web.tar.gz"
    curl -fsSL "$web_url" -o "$tmp/web.tar.gz" \
        || die "couldn't download the website from the latest github release of $REPO. is there a release yet?"
fi

release="$WEB_ROOT/releases/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$release"
tar -xzf "$tmp/web.tar.gz" -C "$release"
[[ -f "$release/index.html" ]] || die "the website archive doesn't contain index.html"

# a page that's still open (an installed app can stay open for days) loads
# parts of its own version later, like the changelogs. so the files of the
# versions before stay for 30 days next to the new ones. their names never
# repeat (each build has its own), and they're hard links, so they take no
# extra space
carried=0
for old in "$WEB_ROOT"/releases/*/; do
    old="${old%/}"
    [[ "$old" != "$release" && -d "$old/_app/immutable" ]] || continue
    while IFS= read -r file; do
        [[ -e "$release/$file" ]] && continue
        mkdir -p "$release/${file%/*}"
        ln "$old/$file" "$release/$file" 2>/dev/null || cp -p "$old/$file" "$release/$file"
        carried=$((carried + 1))
    done < <(cd "$old" && find _app/immutable -type f -mtime -30)
done
(( carried == 0 )) || info "$carried files of earlier versions stay for pages that are still open"

# notifycenter (announcements, push notifications and visit statistics on
# the website) is set up in .env. the website reads its address and the
# app's public key from /notifycenter.json, without that file all of it is
# off. the secret key stays in .env (monitor.sh uses it), never on the website
if ! grep -qE '^NOTIFYCENTER_URL=' "$INSTALL_DIR/.env"; then
    # older settings get the empty keys, so they're easy to find
    printf '\n%s\n' "$(sed -n '/^# ---- notifycenter/,/^NOTIFYCENTER_SECRET_KEY=/p' "$SCRIPT_DIR/.env.example")" >> "$INSTALL_DIR/.env"
fi
nc_url="$(env_get NOTIFYCENTER_URL)"; nc_url="${nc_url%/}"
nc_key="$(env_get NOTIFYCENTER_PUBLIC_KEY)"
if [[ -z "$nc_url" && -z "$nc_key" ]]; then
    info "notifycenter is off (NOTIFYCENTER_URL and NOTIFYCENTER_PUBLIC_KEY in $INSTALL_DIR/.env)"
elif [[ "$nc_key" == sk_* ]]; then
    warn "NOTIFYCENTER_PUBLIC_KEY is a secret key (sk_…), which must never be on the website. notifycenter stays off."
    warn "put the app's public key (pk_…) there, and the secret key in NOTIFYCENTER_SECRET_KEY."
elif [[ ! "$nc_url" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[A-Za-z0-9._~/-]*)?$ ]]; then
    warn "NOTIFYCENTER_URL isn't an https address (like https://nc.example.com), notifycenter stays off"
elif [[ ! "$nc_key" =~ ^pk_[A-Za-z0-9_-]{8,128}$ ]]; then
    warn "NOTIFYCENTER_PUBLIC_KEY isn't a public key (pk_…), notifycenter stays off"
else
    printf '{"server":"%s","key":"%s"}\n' "$nc_url" "$nc_key" > "$release/notifycenter.json"
    ok "notifycenter is on ($nc_url)"
fi

# switch atomically, then keep only the last 3 versions
ln -sfn "$release" "$WEB_ROOT/current.new"
mv -Tf "$WEB_ROOT/current.new" "$WEB_ROOT/current"
ls -1dt "$WEB_ROOT"/releases/* | tail -n +4 | xargs -r rm -rf
chmod -R a+rX "$WEB_ROOT"
ok "website in $WEB_ROOT/current"

if ! grep -rqF "https://$API_DOMAIN" "$release/_app" 2>/dev/null; then
    warn "this build of the website uses a different api than https://$API_DOMAIN/."
    warn "set the WEB_DEFAULT_API repository variable on github and make a new release, see deploy/README.md."
fi

# ---------------------------------------------------------------- nginx
echo
bold "4. nginx"

if [[ -d /etc/nginx/sites-available && -d /etc/nginx/sites-enabled ]]; then
    available=/etc/nginx/sites-available
    enabled=/etc/nginx/sites-enabled
else
    available=/etc/nginx/conf.d
    enabled=""
fi

written=()
backups=()
rollback() {
    for file in "${written[@]}"; do rm -f "$file"; done
    for backup in "${backups[@]}"; do mv -f "$backup" "${backup%.fetchr-backup}"; done
}

for name in fetchr-web fetchr-api; do
    target="$available/$name.conf"
    # certbot adds https to these files, so an existing file is kept as is
    if [[ -f "$target" ]]; then
        ok "$target already exists, keeping it"
        continue
    fi

    sed -e "s/__WEB_DOMAIN__/$WEB_DOMAIN/g" \
        -e "s/__API_DOMAIN__/$API_DOMAIN/g" \
        -e "s/__API_PORT__/$API_PORT/g" \
        "$SCRIPT_DIR/nginx/$name.conf" > "$target"
    written+=("$target")

    if [[ -n "$enabled" ]]; then
        ln -sf "$target" "$enabled/$name.conf"
        written+=("$enabled/$name.conf")
    fi
done

# the port of an existing api config follows the settings
api_conf="$available/fetchr-api.conf"
if ! grep -qF "127.0.0.1:$API_PORT;" "$api_conf"; then
    cp "$api_conf" "$api_conf.fetchr-backup"
    backups+=("$api_conf.fetchr-backup")
    sed -i -E "s#proxy_pass http://127\.0\.0\.1:[0-9]+;#proxy_pass http://127.0.0.1:$API_PORT;#" "$api_conf"
fi

# web configs from older versions don't send .mjs files (ffmpeg in the
# browser) as javascript, so on-device processing always failed. the block is
# added to each server block of the site (certbot may have made more than one).
web_conf="$available/fetchr-web.conf"
if ! grep -qF "fetchr-mjs" "$web_conf"; then
    cp "$web_conf" "$web_conf.fetchr-backup"
    backups+=("$web_conf.fetchr-backup")
    awk '
        { print }
        /^[[:space:]]*root \/var\/www\/fetchr\/current;/ {
            print ""
            print "    # fetchr-mjs: javascript modules (ffmpeg in the browser). nginx versions"
            print "    # that don'"'"'t know the .mjs extension send it as application/octet-stream,"
            print "    # and browsers refuse to run that as a module."
            print "    location ~* \\.mjs$ {"
            print "        default_type text/javascript;"
            print "    }"
        }
    ' "$web_conf.fetchr-backup" > "$web_conf"
    ok "javascript modules (.mjs) are sent with the right type now"
fi

# web configs from older versions let browsers keep pages in their cache, so
# an old fetchr could show up after an update, and a missing file in
# _app/immutable (404) was cached for a year
if ! grep -qF "fetchr-fresh" "$web_conf"; then
    if [[ ! -f "$web_conf.fetchr-backup" ]]; then
        cp "$web_conf" "$web_conf.fetchr-backup"
        backups+=("$web_conf.fetchr-backup")
    fi
    awk '
        BEGIN {
            print "# fetchr-fresh: pages are checked for a new version of fetchr every time"
            print "# they are opened (an unchanged page is a quick \"304 not modified\"), so"
            print "# browsers do not keep showing an old fetchr from their cache"
            print "map $sent_http_content_type $fetchr_web_cache {"
            print "    ~^text/html \"no-cache\";"
            print "    default \"\";"
            print "}"
            print ""
        }
        /add_header Cache-Control "public, max-age=31536000, immutable" always;/ {
            sub(/ always;/, ";")
        }
        { print }
        /^[[:space:]]*root \/var\/www\/fetchr\/current;/ {
            print "    add_header Cache-Control $fetchr_web_cache;"
        }
    ' "$web_conf" > "$web_conf.new"
    cat "$web_conf.new" > "$web_conf" && rm -f "$web_conf.new"
    ok "pages are checked for a new version of fetchr every time now"
fi

if ! nginx -t > "$tmp/nginx-test" 2>&1; then
    cat "$tmp/nginx-test" >&2
    rollback
    die "the new nginx config didn't pass nginx -t, so it was removed again. nothing else was changed."
fi
for backup in "${backups[@]}"; do rm -f "$backup"; done

systemctl reload nginx
ok "nginx reloaded with $WEB_DOMAIN and $API_DOMAIN"

# ---------------------------------------------------------------- containers
echo
bold "5. containers"

cd "$INSTALL_DIR"
docker compose pull

# data of the cloudflare warp client that ran before lightwarp: kept as an
# archive, and the folder is emptied for lightwarp's own accounts
if [[ ( -f warp-data/reg.json || -f warp-data/conf.json ) && ! -f warp-data/accounts.json ]]; then
    warp_backup="warp-data-old-$(date +%Y%m%d%H%M%S).tgz"
    docker compose stop warp > /dev/null 2>&1 || true
    tar -czf "$warp_backup" warp-data
    chmod 600 "$warp_backup"
    find warp-data -mindepth 1 -delete
    ok "warp is lightwarp now. the old warp client's data is in $INSTALL_DIR/$warp_backup"
fi

docker compose up -d --remove-orphans
if (( lightwarp_changed )); then
    docker compose restart warp > /dev/null || warn "couldn't restart warp for its new settings: docker compose restart warp"
fi
ok "containers are running"

info "waiting for the api..."
for _ in $(seq 1 30); do
    if curl -fs "http://127.0.0.1:$API_PORT/" > "$tmp/info" 2>/dev/null; then break; fi
    sleep 2
done
grep -q '"fetchr"' "$tmp/info" 2>/dev/null && ok "api answers on 127.0.0.1:$API_PORT" || warn "the api doesn't answer yet, check: docker compose -f $INSTALL_DIR/docker-compose.yml logs api"

# the api runs the version that was just released
api_version="$(grep -o '"version":"[^"]*"' "$tmp/info" 2>/dev/null | head -n1 | cut -d'"' -f4 || true)"
pinned="$(env_get FETCHR_VERSION)"
if [[ -n "$pinned" && "$pinned" != "latest" && "$pinned" != "${RELEASE_VERSION%%.*}" ]]; then
    # an older version pinned in .env
    api_version=""
fi
if [[ -n "$api_version" && -n "$RELEASE_VERSION" ]]; then
    [[ "$api_version" == "$RELEASE_VERSION" ]] \
        && ok "the api runs v$api_version, the latest release" \
        || warn "the api runs v$api_version, but the latest release is v$RELEASE_VERSION. run this again in a few minutes"
fi

# lightwarp registers its accounts on the first start, which takes a moment
info "checking warp..."
warp_healthy=""
for _ in $(seq 1 30); do
    warp_healthy="$(docker compose exec -T warp lightwarp status 2>/dev/null | grep -oE '[0-9]+/[0-9]+ healthy' || true)"
    [[ "$warp_healthy" =~ ^([0-9]+)/([0-9]+) ]] && (( BASH_REMATCH[1] > 0 && BASH_REMATCH[1] == BASH_REMATCH[2] )) && break
    sleep 4
done
if [[ "$warp_healthy" =~ ^([1-9][0-9]*)/ ]]; then
    ok "warp is connected (lightwarp: ${warp_healthy/healthy/tunnels healthy})"
else
    warn "warp isn't connected yet (${warp_healthy:-no answer}), check: docker compose -f $INSTALL_DIR/docker-compose.yml exec warp lightwarp status"
fi

# yt-dlp (for sites fetchr doesn't support itself), unless it's turned off in .env
if docker compose config --services 2>/dev/null | grep -qx ytdlp; then
    ytdlp_version=""
    for _ in $(seq 1 15); do
        ytdlp_version="$(docker compose exec -T ytdlp python -c "import json, urllib.request; print(json.load(urllib.request.urlopen('http://127.0.0.1:4417/health', timeout=5))['version'])" 2>/dev/null || true)"
        [[ -n "$ytdlp_version" ]] && break
        sleep 2
    done
    [[ -n "$ytdlp_version" ]] && ok "yt-dlp $ytdlp_version answers" || warn "yt-dlp doesn't answer yet, check: docker compose -f $INSTALL_DIR/docker-compose.yml logs ytdlp"
fi

# ---------------------------------------------------------------- monitor
echo
bold "6. monitoring"

cp "$SCRIPT_DIR/monitor.sh" "$INSTALL_DIR/monitor.sh"
chmod 755 "$INSTALL_DIR/monitor.sh"
cp "$SCRIPT_DIR/cookie.sh" "$INSTALL_DIR/cookie.sh"
cp "$SCRIPT_DIR/instagram-login.py" "$INSTALL_DIR/instagram-login.py"
chmod 755 "$INSTALL_DIR/cookie.sh"
chmod 644 "$INSTALL_DIR/instagram-login.py"

if systemctl list-unit-files fetchr-monitor.timer > /dev/null 2>&1 && [[ -f /etc/systemd/system/fetchr-monitor.timer ]]; then
    ok "monitoring is on (updated)"
elif confirm "check fetchr every 10 minutes, fix what's possible and alert the bot's admins in telegram?"; then
    sed "s#__INSTALL_DIR__#$INSTALL_DIR#g" "$SCRIPT_DIR/systemd/fetchr-monitor.service" > /etc/systemd/system/fetchr-monitor.service
    cp "$SCRIPT_DIR/systemd/fetchr-monitor.timer" /etc/systemd/system/fetchr-monitor.timer
    systemctl daemon-reload
    systemctl enable --now fetchr-monitor.timer > /dev/null 2>&1
    ok "monitoring is on"
    [[ -n "$(env_get BOT_ADMIN_IDS)" ]] || warn "alerts go to the bot's admins: set BOT_TOKEN and BOT_ADMIN_IDS in $INSTALL_DIR/.env"
else
    info "monitoring is off. turn it on later by running this script again."
fi

# ---------------------------------------------------------------- https
echo
bold "7. https"

if grep -q "listen 443" "$available/fetchr-web.conf" && grep -q "listen 443" "$available/fetchr-api.conf"; then
    ok "https is already set up"
else
    server_ip="$(curl -4 -fs --max-time 5 https://api.ipify.org || true)"
    for domain in "$WEB_DOMAIN" "$API_DOMAIN"; do
        resolved="$(getent ahostsv4 "$domain" | awk 'NR == 1 { print $1 }')"
        if [[ -z "$resolved" ]]; then
            warn "$domain doesn't resolve yet. add an A record pointing to ${server_ip:-this server}."
        elif [[ -n "$server_ip" && "$resolved" != "$server_ip" ]]; then
            warn "$domain points to $resolved, but this server is $server_ip."
        fi
    done

    if ! command -v certbot > /dev/null; then
        if confirm "install certbot (free https certificates from let's encrypt) with apt?"; then
            apt-get update && apt-get install -y certbot python3-certbot-nginx
        fi
    fi

    if command -v certbot > /dev/null && confirm "get https certificates for $WEB_DOMAIN and $API_DOMAIN now? (dns must already point here)"; then
        email="$(ask "email for certificate expiry notices" "")"
        email_args=(--register-unsafely-without-email)
        [[ -n "$email" ]] && email_args=(-m "$email")
        # certbot only edits the server blocks of these two domains
        certbot --nginx --non-interactive --agree-tos --redirect "${email_args[@]}" \
            -d "$WEB_DOMAIN" -d "$API_DOMAIN" \
            && ok "https is set up" \
            || warn "certbot failed. once dns points here, run: certbot --nginx -d $WEB_DOMAIN -d $API_DOMAIN"
    else
        warn "no https yet. later run: certbot --nginx -d $WEB_DOMAIN -d $API_DOMAIN"
    fi
fi

# ---------------------------------------------------------------- done
echo
bold "done!"
info "website: https://$WEB_DOMAIN"
info "api:     https://$API_DOMAIN"
info "settings: $INSTALL_DIR/.env (after changing it: cd $INSTALL_DIR && docker compose up -d)"
[[ "$(env_get COMPOSE_PROFILES)" == *bot* ]] && info "telegram bot is on" || info "telegram bot is off (see deploy/README.md to turn it on)"
info "to update later, run this script again."
info "status of everything: sudo $INSTALL_DIR/monitor.sh --report"
