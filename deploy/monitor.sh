#!/usr/bin/env bash
# checks fetchr every few minutes (run by the fetchr-monitor systemd timer),
# fixes what it can and tells the bot's admins in telegram when something
# breaks or works again.
#
#   sudo /opt/fetchr/monitor.sh               run the checks (what the timer does)
#   sudo /opt/fetchr/monitor.sh --report      only show the results, no fixes or alerts
#   sudo /opt/fetchr/monitor.sh --test-alert  send a test message to the admins
#   sudo /opt/fetchr/monitor.sh --test-notice check the notifycenter secret key
#                                             (nothing is shown on the website)
#
# checks: the api answers, warp is connected, a youtube video can actually be
# downloaded, yt-dlp answers, all containers run, and the disk isn't full.
# fixes: restarts a stuck api, warp or yt-dlp, and when youtube doesn't work,
# youtube is checked through each warp tunnel on its own: lightwarp gives the
# tunnels whose ip youtube blocks a new account, which comes with a new ip,
# the others keep theirs (up to 3 times, then again at most every 15 minutes
# while youtube still fails).
# when youtube fails in two checks in a row, the website shows a banner about
# it until two checks in a row work (with notifycenter, see NOTIFYCENTER_* in
# .env).

set -uo pipefail

INSTALL_DIR="${INSTALL_DIR:-/opt/fetchr}"
STATE_DIR="${STATE_DIR:-/var/lib/fetchr-monitor}"
MODE="${1:-}"

cd "$INSTALL_DIR" || { echo "no fetchr installation in $INSTALL_DIR" >&2; exit 1; }
mkdir -p "$STATE_DIR"

env_get() {
    grep -E "^$1=" .env 2>/dev/null | tail -n1 | cut -d= -f2- || true
}

API_PORT="$(env_get API_PORT)"; API_PORT="${API_PORT:-9000}"
ADMIN_IDS="$(env_get BOT_ADMIN_IDS)"
LANGUAGE="$(env_get MONITOR_LANGUAGE)"; LANGUAGE="${LANGUAGE:-fa}"
# a short, old video that's unlikely to disappear ("me at the zoo")
YOUTUBE_URL="$(env_get MONITOR_YOUTUBE_URL)"; YOUTUBE_URL="${YOUTUBE_URL:-https://www.youtube.com/watch?v=jNQXAC9IVRw}"
# tried when that one fails, so a problem with one video doesn't count as
# youtube being down
YOUTUBE_SECOND_URL="https://www.youtube.com/watch?v=dQw4w9WgXcQ"
[[ "$YOUTUBE_URL" != *dQw4w9WgXcQ* ]] || YOUTUBE_SECOND_URL="https://www.youtube.com/watch?v=jNQXAC9IVRw"
DISK_LIMIT="${DISK_LIMIT:-90}"

compose() { docker compose "$@"; }
log() { echo "$(date -Is) $*"; }

# ------------------------------------------------------------ messages

# the tunnels that got new accounts (REPLACED, e.g. "2 4") for the messages:
# "tunnel 2" or "tunnels 2, 4", in persian with persian digits
tunnel_names() {
    local names="${REPLACED// /, }"
    if [[ "$LANGUAGE" == "fa" ]]; then
        local digit persian=(۰ ۱ ۲ ۳ ۴ ۵ ۶ ۷ ۸ ۹)
        for digit in 0 1 2 3 4 5 6 7 8 9; do
            names="${names//$digit/${persian[$digit]}}"
        done
        names="${names//,/،}"
        [[ "$REPLACED" == *" "* ]] && echo "تونل‌های $names" || echo "تونل $names"
    else
        [[ "$REPLACED" == *" "* ]] && echo "tunnels $names" || echo "tunnel $names"
    fi
}

text() {
    local key="$1"
    if [[ "$LANGUAGE" == "fa" ]]; then
        case "$key" in
            api.fail) echo "🔴 API پاسخ نمی‌دهد." ;;
            api.ok) echo "🟢 API دوباره کار می‌کند." ;;
            api.fixed) echo "🔧 API پاسخ نمی‌داد و دوباره راه‌اندازی شد. الان کار می‌کند." ;;
            warp.fail) echo "🔴 WARP وصل نیست. دانلود از یوتیوب کار نمی‌کند." ;;
            warp.ok) echo "🟢 WARP دوباره وصل است." ;;
            warp.fixed) echo "🔧 WARP وصل نبود و دوباره راه‌اندازی شد. الان وصل است." ;;
            youtube.fail) echo "🔴 دانلود از یوتیوب کار نمی‌کند." ;;
            youtube.ok) echo "🟢 دانلود از یوتیوب دوباره کار می‌کند." ;;
            youtube.fixed) echo "🔧 یوتیوب IP $(tunnel_names) WARP را بلاک کرده بود. LightWarp فقط به $(tunnel_names) حساب جدیدی با IP جدید داد و بقیه‌ی تونل‌ها دست نخوردند. دانلود از یوتیوب دوباره کار می‌کند." ;;
            youtube.unfixed)
                if [[ -n "$REPLACED" ]]; then
                    echo "حساب جدید برای $(tunnel_names) WARP هم کمکی نکرد. هر ۱۵ دقیقه دوباره امتحان می‌شود."
                else
                    echo "یوتیوب IP هیچ‌کدام از تونل‌های WARP را بلاک نکرده است، پس IP جدید کمکی نمی‌کند."
                fi
                echo "لاگ‌ها را بررسی کنید: docker compose logs api warp youtube-pot"
                [[ -z "$TUNNEL_RESULTS" ]] || printf '%s\n' "$TUNNEL_RESULTS" ;;
            containers.fail) echo "🔴 این کانتینرها اجرا نمی‌شوند:" ;;
            containers.ok) echo "🟢 همه‌ی کانتینرها دوباره اجرا می‌شوند." ;;
            ytdlp.fail) echo "🔴 yt-dlp پاسخ نمی‌دهد. لینک سایت‌هایی که fetchr خودش پشتیبانی نمی‌کند کار نمی‌کند." ;;
            ytdlp.ok) echo "🟢 yt-dlp دوباره کار می‌کند." ;;
            ytdlp.fixed) echo "🔧 yt-dlp پاسخ نمی‌داد و دوباره راه‌اندازی شد. الان کار می‌کند." ;;
            disk.fail) echo "🔴 دیسک سرور تقریباً پر است:" ;;
            disk.ok) echo "🟢 فضای دیسک دوباره کافی است." ;;
            test) echo "✅ پیام آزمایشی نظارت fetchr. هشدارها به همین‌جا فرستاده می‌شوند." ;;
            server) echo "سرور" ;;
        esac
    else
        case "$key" in
            api.fail) echo "🔴 the api doesn't answer." ;;
            api.ok) echo "🟢 the api works again." ;;
            api.fixed) echo "🔧 the api didn't answer and was restarted. it works now." ;;
            warp.fail) echo "🔴 warp isn't connected. youtube downloads don't work." ;;
            warp.ok) echo "🟢 warp is connected again." ;;
            warp.fixed) echo "🔧 warp wasn't connected and was restarted. it's connected now." ;;
            youtube.fail) echo "🔴 youtube downloads don't work." ;;
            youtube.ok) echo "🟢 youtube downloads work again." ;;
            youtube.fixed) echo "🔧 youtube had blocked the ip of warp's $(tunnel_names). lightwarp gave only $(tunnel_names) a new account with a new ip, the other tunnels kept theirs. youtube downloads work again." ;;
            youtube.unfixed)
                if [[ -n "$REPLACED" ]]; then
                    echo "new accounts for warp's $(tunnel_names) didn't help, it's tried again every 15 minutes."
                else
                    echo "youtube doesn't block the ip of any warp tunnel, so new ips wouldn't help."
                fi
                echo "check the logs: docker compose logs api warp youtube-pot"
                [[ -z "$TUNNEL_RESULTS" ]] || printf '%s\n' "$TUNNEL_RESULTS" ;;
            containers.fail) echo "🔴 these containers aren't running:" ;;
            containers.ok) echo "🟢 all containers are running again." ;;
            ytdlp.fail) echo "🔴 yt-dlp doesn't answer. links from sites fetchr doesn't support itself don't work." ;;
            ytdlp.ok) echo "🟢 yt-dlp works again." ;;
            ytdlp.fixed) echo "🔧 yt-dlp didn't answer and was restarted. it works now." ;;
            disk.fail) echo "🔴 the server's disk is almost full:" ;;
            disk.ok) echo "🟢 there's enough disk space again." ;;
            test) echo "✅ test message from fetchr's monitor. alerts will be sent here." ;;
            server) echo "server" ;;
        esac
    fi
}

# sends a message to every admin through the bot. the bot's container knows
# the token and the telegram api (also a local bot api server), so it's used
# when it runs. otherwise telegram is called directly.
alert() {
    local message
    message="🖥 fetchr · $(hostname)"$'\n\n'"$1"
    log "alert: $1"

    [[ -n "$ADMIN_IDS" ]] || { log "no BOT_ADMIN_IDS in .env, the alert isn't sent"; return; }

    if [[ -n "$(compose ps -q --status running bot 2>/dev/null)" ]]; then
        # shellcheck disable=SC2016 # javascript, not shell
        compose exec -T -e ALERT_TEXT="$message" -e ALERT_CHATS="$ADMIN_IDS" bot node -e '
            const api = (process.env.TELEGRAM_API_URL || "https://api.telegram.org").replace(/\/+$/, "");
            const chats = process.env.ALERT_CHATS.split(/[,\s]+/).filter(Boolean);
            Promise.all(chats.map(chat_id => fetch(`${api}/bot${process.env.BOT_TOKEN}/sendMessage`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ chat_id, text: process.env.ALERT_TEXT }),
            }))).catch(() => process.exit(1));
        ' > /dev/null 2>&1 && return
    fi

    local token
    token="$(env_get BOT_TOKEN)"
    [[ -n "$token" && -z "$(env_get TELEGRAM_API_URL)" ]] || { log "the bot isn't running, the alert isn't sent"; return; }

    for chat in ${ADMIN_IDS//,/ }; do
        curl -s --max-time 20 "https://api.telegram.org/bot$token/sendMessage" \
            --data-urlencode "chat_id=$chat" --data-urlencode "text=$message" > /dev/null || true
    done
}

# ------------------------------------------------------------ checks

check_api() {
    curl -fs --max-time 10 "http://127.0.0.1:$API_PORT/" 2>/dev/null | grep -q '"fetchr"'
}

# warp is lightwarp: "lightwarp test" checks every tunnel now (its image has
# no shell or curl). tunnel 1 (port 1080) is the one youtube-pot uses (and
# youtube, with the others), so it has to be healthy
check_warp() {
    compose exec -T warp lightwarp test 2>/dev/null \
        | awk '$1 == "1" && $2 ~ /:1080$/ && $3 == "up" && $4 == "ok" { found = 1 } END { exit !found }'
}

# asks the api for a youtube video ($1) and downloads the start of the file,
# which is where blocks show up (getting the info alone often still works).
# what went wrong is in VIDEO_ERROR
check_video() {
    local response url
    VIDEO_ERROR=""
    response="$(curl -s --max-time 60 "http://127.0.0.1:$API_PORT/" \
        -H "accept: application/json" -H "content-type: application/json" \
        -d "{\"url\":\"$1\",\"downloadMode\":\"audio\",\"audioFormat\":\"best\",\"alwaysProxy\":true}" 2>/dev/null)"

    url="$(printf '%s' "$response" | grep -oE '"url":"[^"]+"' | head -n1 | cut -d'"' -f4)"
    if [[ -z "$url" ]]; then
        VIDEO_ERROR="$(printf '%s' "$response" | grep -oE '"code":"[^"]+"' | cut -d'"' -f4)"
        VIDEO_ERROR="${VIDEO_ERROR:-no answer}"
        return 1
    fi

    # the tunnel is fetched locally instead of through the public domain
    url="http://127.0.0.1:$API_PORT/${url#*://*/}"
    local bytes
    bytes="$(curl -s --max-time 60 "$url" 2>/dev/null | head -c 200000 | wc -c)"
    if (( bytes < 10000 )); then
        VIDEO_ERROR="download returned $bytes bytes"
        return 1
    fi
}

# youtube works when one of two videos can be downloaded (YOUTUBE_WORKS).
# YOUTUBE_ERROR is why the first one couldn't, also when the second one could
check_youtube() {
    YOUTUBE_ERROR=""
    YOUTUBE_WORKS=1
    check_video "$YOUTUBE_URL" && return 0

    YOUTUBE_ERROR="$VIDEO_ERROR"
    if check_video "$YOUTUBE_SECOND_URL"; then
        log "youtube: $YOUTUBE_URL failed ($YOUTUBE_ERROR), but $YOUTUBE_SECOND_URL works"
        return 0
    fi

    [[ "$VIDEO_ERROR" == "$YOUTUBE_ERROR" ]] || YOUTUBE_ERROR+=", second video: $VIDEO_ERROR"
    YOUTUBE_WORKS=0
    return 1
}

# lightwarp's tunnels $@ (their numbers) are connected and working
tunnels_up() {
    compose exec -T warp lightwarp test 2>/dev/null | awk -v tunnels="$*" '
        BEGIN { n = split(tunnels, list, " "); for (i = 1; i <= n; i++) wanted[list[i]] = 1 }
        ($1 in wanted) && $3 == "up" && $4 == "ok" { up++ }
        END { exit up != n }'
}

# the video of MONITOR_YOUTUBE_URL (watch?v=, youtu.be/, shorts/)
youtube_id() {
    local id
    id="$(grep -oE '(v=|youtu\.be/|shorts/|embed/)[A-Za-z0-9_-]{11}' <<< "$YOUTUBE_URL" | head -n1)"
    echo "${id: -11}"
}

# the check above goes through whichever tunnel the api's turn is on. this
# one has the api check youtube through each tunnel on its own, the video's
# info and the start of its file (api/src/util/youtube-tunnels.js), a line
# per tunnel in TUNNEL_RESULTS:
#
#   warp:1080 ok 200000 bytes
#   warp:1081 blocked googlevideo 403
#
# "blocked": youtube blocks the tunnel's ip (its bot check, or googlevideo
# refuses its links), which a new ip fixes. BLOCKED gets lightwarp's numbers
# of those tunnels, found by their ports in "lightwarp test" (the number, then
# the address the tunnel listens on). TUNNEL_LOG gets the lines the api's
# youtube service logged meanwhile, which say why a tunnel failed (they aren't
# in the api container's own log). fails when the api can't check (older than
# 1.4.2)
blocked_tunnels() {
    local id ports
    TUNNEL_RESULTS=""
    BLOCKED=""
    id="$(youtube_id)"
    TUNNEL_RESULTS="$(compose exec -T api node src/util/youtube-tunnels.js ${id:+"$id"} 2> "$STATE_DIR/tunnels.log")" \
        || TUNNEL_RESULTS=""
    TUNNEL_LOG="$(grep '^youtube: ' "$STATE_DIR/tunnels.log" 2>/dev/null)"
    rm -f "$STATE_DIR/tunnels.log"
    [[ -n "$TUNNEL_RESULTS" ]] || return 1

    ports="$(awk '$2 == "blocked" { n = split($1, address, ":"); print address[n] }' <<< "$TUNNEL_RESULTS" | tr '\n' ' ')"
    [[ -n "${ports// /}" ]] || return 0
    BLOCKED="$(compose exec -T warp lightwarp test 2>/dev/null | awk -v ports="$ports" '
        BEGIN { n = split(ports, list, " "); for (i = 1; i <= n; i++) blocked[list[i]] = 1 }
        $1 ~ /^[0-9]+$/ { n = split($2, address, ":"); if (address[n] in blocked) print $1 }' | sort -nu | tr '\n' ' ')"
    BLOCKED="${BLOCKED% }"
}

# why the tunnels fail when none of them is blocked, a line each: once when
# every tunnel fails with the same error, else what the api logged for each
tunnel_errors() {
    local error reasons
    error="$(cut -d' ' -f2- <<< "$TUNNEL_RESULTS" | sort -u)"
    if [[ "$error" == "fail "* && "$error" != *$'\n'* ]]; then
        # without the tunnel's name the api's lines are the same
        reasons="$(sed -nE 's/ through [^ ]*:[0-9]+//; s/^youtube: //p' <<< "$TUNNEL_LOG" \
            | awk '!seen[$0]++ { printf "%s%s", (n++ ? "; " : ""), $0 }')"
        echo "youtube: every tunnel fails with the same error: ${error#fail }${reasons:+ ($reasons)}"
    elif [[ -n "$TUNNEL_LOG" ]]; then
        printf '%s\n' "$TUNNEL_LOG"
    fi
}

check_containers() {
    local expected running missing=()
    expected="$(compose config --services 2>/dev/null)"
    running="$(compose ps --status running --services 2>/dev/null)"
    for service in $expected; do
        grep -qx "$service" <<< "$running" || missing+=("$service")
    done
    MISSING_CONTAINERS="${missing[*]}"
    [[ ${#missing[@]} -eq 0 ]]
}

# yt-dlp (for other sites) answers. it's optional: true when it's turned off
has_ytdlp() { compose config --services 2>/dev/null | grep -qx ytdlp; }

check_ytdlp() {
    compose exec -T ytdlp python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:4417/health', timeout=10)" > /dev/null 2>&1
}

check_disk() {
    DISK_USAGE="$(df --output=pcent / | tail -n1 | tr -dc '0-9')"
    (( DISK_USAGE < DISK_LIMIT ))
}

# ------------------------------------------------------------ fixes

# true if the fix ran less than $2 seconds ago (fixes are rate limited)
recently() {
    local file="$STATE_DIR/fix-$1"
    [[ -f "$file" ]] && (( $(date +%s) - $(cat "$file") < $2 ))
}

mark_fix() {
    date +%s > "$STATE_DIR/fix-$1"
}

wait_for() {
    # wait_for check seconds [arguments of the check]
    local check="$1" deadline=$(( $(date +%s) + $2 ))
    shift 2
    while (( $(date +%s) < deadline )); do
        "$check" "$@" && return 0
        sleep 5
    done
    return 1
}

fix_api() {
    recently api 1800 && return 1
    mark_fix api
    log "restarting the api"
    compose restart api > /dev/null 2>&1
    wait_for check_api 60
}

fix_ytdlp() {
    recently ytdlp 1800 && return 1
    mark_fix ytdlp
    log "restarting yt-dlp"
    compose restart ytdlp > /dev/null 2>&1
    wait_for check_ytdlp 60
}

fix_warp() {
    recently warp 1800 && return 1
    mark_fix warp
    log "restarting warp"
    compose restart warp > /dev/null 2>&1
    wait_for check_warp 90
}

# youtube blocks an ip with its bot check, or googlevideo refuses the links
# it gives there (403). the api already tries its other tunnels then (and asks
# lightwarp for new accounts), but the check above only went through one of
# them. so youtube is checked through each tunnel on its own, and only the
# blocked ones get a new account from lightwarp, which comes with a new ip.
# the other tunnels keep theirs. then youtube is checked again
fix_youtube() {
    recently youtube 900 && return 1
    mark_fix youtube
    YOUTUBE_FIX_TRIED=1
    REPLACED=""

    local attempt tunnel line
    for attempt in 1 2 3; do
        if ! blocked_tunnels; then
            # an api that can't check each tunnel: tunnel 1, like before 1.4.2
            [[ "$YOUTUBE_ERROR" == *"error.api.youtube.login"* ]] || return 1
            BLOCKED=1
        elif [[ -z "$BLOCKED" ]]; then
            log "youtube: no tunnel's ip is blocked, a new ip wouldn't help ($(paste -sd ';' <<< "$TUNNEL_RESULTS" | sed 's/;/; /g'))"
            while IFS= read -r line; do
                [[ -z "$line" ]] || log "$line"
            done <<< "$(tunnel_errors)"
            return 1
        fi

        for tunnel in $BLOCKED; do
            log "youtube blocks tunnel $tunnel's ip, new warp account ($attempt/3): $(compose exec -T warp lightwarp replace "$tunnel" 2>&1 | tail -n1)"
        done
        REPLACED="$(tr ' ' '\n' <<< "$REPLACED $BLOCKED" | sed '/^$/d' | sort -nu | paste -sd ' ')"

        # shellcheck disable=SC2086 # the numbers of the tunnels
        wait_for tunnels_up 60 $BLOCKED || continue
        check_youtube && return 0
    done
    return 1
}

# ------------------------------------------------------------ notice on the website

# while youtube downloads don't work, the website shows a banner about it.
# it's published through notifycenter (NOTIFYCENTER_URL and
# NOTIFYCENTER_SECRET_KEY in .env, nothing happens without them) when a
# second check in a row fails, and archived when a second check in a row
# works: while youtube comes and goes it stays the same banner. it ends by
# itself after a day unless it's extended, so it doesn't stay up when the
# monitor stops. the secret key is sent in a header that curl reads from
# a pipe: it's never on a command line or in the log
NOTICE="$STATE_DIR/notice-youtube"

notice_on() {
    local url key
    url="$(env_get NOTIFYCENTER_URL)"
    key="$(env_get NOTIFYCENTER_SECRET_KEY)"
    [[ "$url" =~ ^https://[^/[:space:]]+ || "$url" =~ ^http://(127\.0\.0\.1|localhost)(:[0-9]+)?(/|$) ]] \
        && [[ "$key" =~ ^sk_[A-Za-z0-9_-]+$ ]]
}

# notice_request method path [json] [idempotency key]: the answer is in
# NOTICE_BODY, its http status in NOTICE_STATUS and its Location header (of a
# new notification) in NOTICE_LOCATION. fails unless it's 2xx
notice_request() {
    local url response
    url="$(env_get NOTIFYCENTER_URL)"; url="${url%/}"
    response="$(curl -s --max-time 20 -X "$1" "$url$2" \
        -H @<(printf 'Authorization: Bearer %s\n' "$(env_get NOTIFYCENTER_SECRET_KEY)") \
        -H "content-type: application/json" \
        ${4:+-H "Idempotency-Key: $4"} \
        ${3:+--data-binary "$3"} \
        -D "$NOTICE.headers" \
        -w $'\n%{http_code}' 2>/dev/null)"
    NOTICE_STATUS="${response##*$'\n'}"
    NOTICE_BODY="${response%$'\n'*}"
    NOTICE_LOCATION="$(tr -d '\r' < "$NOTICE.headers" 2>/dev/null | grep -i '^location:' | tail -n1 | cut -d: -f2- | tr -d ' ')"
    rm -f "$NOTICE.headers"
    if [[ "$NOTICE_STATUS" != 2?? ]]; then
        local error
        error="$(printf '%s' "$NOTICE_BODY" | grep -oE '"message":"[^"]*"' | head -n1 | cut -d'"' -f4)"
        log "notifycenter: $1 $2 failed (${NOTICE_STATUS/#000/no answer}${error:+: $error})"
        return 1
    fi
}

notice_expiry() { date -u -d "+1 day" +%Y-%m-%dT%H:%M:%SZ; }

# the id of the notification notifycenter just made or gave again (the
# answer to POST /v1/notifications): the Location header of a new one
# (/v1/notifications/<id>, the path its other endpoints take), else the
# answer's own id, its first field (nested objects come after it). it's only
# kept when GET /v1/notifications/<id> answers with the monitor's banner, the
# path the archive endpoint takes too. it's in NOTICE_ID
notice_id() {
    NOTICE_ID=""
    local id
    if [[ "$NOTICE_LOCATION" =~ /v1/notifications/([A-Za-z0-9_-]+)$ ]]; then
        id="${BASH_REMATCH[1]}"
    else
        id="$(printf '%s' "$NOTICE_BODY" | grep -oE '^\{"id":"[A-Za-z0-9_-]+"' | cut -d'"' -f4)"
    fi
    [[ -n "$id" ]] || { log "notifycenter: no id in the answer"; return 1; }

    notice_request GET "/v1/notifications/$id" || return 1
    if [[ "$NOTICE_BODY" != *'"source":"fetchr-monitor"'* ]]; then
        log "notifycenter: $id isn't the banner about youtube"
        return 1
    fi
    NOTICE_ID="$id"
}

# archives the monitor's banners that notifycenter still shows (found by
# their data): for when the id that was kept doesn't lead to one anymore.
# fails unless all of them are archived
notice_archive_found() {
    notice_request GET "/v1/notifications?status=active&limit=100&q=YouTube%20downloads" || return 1
    local id ids failed=0
    ids="$(printf '%s' "$NOTICE_BODY" | sed 's/{"id":"/\n&/g' \
        | grep -F '"source":"fetchr-monitor"' | grep -oE '^\{"id":"[A-Za-z0-9_-]+"' | cut -d'"' -f4)"
    if [[ -z "$ids" ]]; then
        log "notifycenter: the website shows no banner about youtube"
        return 0
    fi
    for id in $ids; do
        if notice_request POST "/v1/notifications/$id/archive"; then
            log "notifycenter: the banner about youtube is archived ($id)"
        else
            failed=1
        fi
    done
    return "$failed"
}

notice_youtube() {
    cat <<JSON
{"display":"banner","level":"warning",
 "title":"YouTube downloads don't work right now",
 "body":"YouTube is blocking our servers at the moment. We're working on it, other sites work as usual.",
 "translations":{
  "fa":{"title":"دانلود از یوتیوب فعلاً کار نمی‌کند",
        "body":"یوتیوب در حال حاضر جلوی سرورهای ما را گرفته است. در حال رفع مشکل هستیم، بقیه‌ی سایت‌ها مثل همیشه کار می‌کنند."},
  "ru":{"title":"Скачивание с YouTube сейчас не работает",
        "body":"YouTube сейчас блокирует наши серверы. Мы уже решаем проблему, остальные сайты работают как обычно."}},
 "dismissible":true,"appearance":{"position":"top","duration":0},
 "endsAt":"$(notice_expiry)","data":{"source":"fetchr-monitor","check":"youtube"}}
JSON
}

# publishes the banner, or extends it every few hours while youtube still fails
notice_publish() {
    notice_on || return 0
    local id
    if [[ -s "$NOTICE" ]]; then
        [[ -n "$(find "$NOTICE" -mmin +180)" ]] || return 0
        id="$(cat "$NOTICE")"
        if notice_request PATCH "/v1/notifications/$id" "{\"endsAt\":\"$(notice_expiry)\"}"; then
            touch "$NOTICE"
        elif [[ "$NOTICE_STATUS" == 404 ]]; then
            # a banner deleted in notifycenter isn't published again in this outage
            log "notifycenter: the banner about youtube ($id) was deleted there, it isn't published again until youtube works"
            touch "$NOTICE"
        fi
        return 0
    fi

    # every try of one outage uses the same idempotency key, so a request
    # whose answer got lost doesn't make a second banner
    [[ -s "$NOTICE.key" ]] || echo "fetchr-monitor-youtube-$(date +%s)-$RANDOM" > "$NOTICE.key"
    notice_request POST /v1/notifications "$(notice_youtube)" "$(cat "$NOTICE.key")" || return 0
    # without a good id the key stays, the next run gets the same banner
    notice_id || return 0
    id="$NOTICE_ID"
    echo "$id" > "$NOTICE"
    rm -f "$NOTICE.key"
    log "notifycenter: the website shows a banner about youtube ($id)"
}

notice_archive() {
    [[ -s "$NOTICE" || -s "$NOTICE.key" ]] || return 0
    notice_on || return 0
    local id
    if [[ -s "$NOTICE" ]]; then
        id="$(cat "$NOTICE")"
    else
        # the banner may have been made without its id reaching us: the same
        # idempotency key gives its id (or makes it, and it's archived below)
        notice_request POST /v1/notifications "$(notice_youtube)" "$(cat "$NOTICE.key")" || return 0
        notice_id
        id="$NOTICE_ID"
    fi

    if [[ -n "$id" ]] && notice_request POST "/v1/notifications/$id/archive"; then
        log "notifycenter: the banner about youtube is archived ($id)"
    elif [[ -z "$id" || "$NOTICE_STATUS" == 404 ]]; then
        # no banner has that id (deleted in notifycenter, or the id is wrong):
        # it isn't counted as archived, the monitor's banners still shown are
        # looked for instead
        [[ -z "$id" ]] || log "notifycenter: no banner has the id $id (404), looking for the banners about youtube"
        notice_archive_found || return 0
    else
        return 0
    fi
    rm -f "$NOTICE" "$NOTICE.key"
}

# ------------------------------------------------------------ state

# alerts are sent only when a check changes between ok and failing
previous() {
    cat "$STATE_DIR/$1" 2>/dev/null || echo ok
}

report() {
    # report name ok|fail [details] [fixed]
    local name="$1" status="$2" details="${3:-}" fixed="${4:-}"

    if [[ "$MODE" == "--report" ]]; then
        printf '%-11s %s %s\n' "$name" "$status" "$details"
        return
    fi

    local before
    before="$(previous "$name")"
    echo "$status" > "$STATE_DIR/$name"

    if [[ -n "$fixed" ]]; then
        alert "$(text "$name.fixed")"
    elif [[ "$status" == "fail" && "$before" == "ok" ]]; then
        alert "$(text "$name.fail")${details:+ $details}"
    elif [[ "$status" == "ok" && "$before" == "fail" ]]; then
        alert "$(text "$name.ok")"
    fi
}

# ------------------------------------------------------------ run

if [[ "$MODE" == "--test-alert" ]]; then
    alert "$(text test)"
    exit 0
fi

if [[ "$MODE" == "--test-notice" ]]; then
    notice_on || { echo "NOTIFYCENTER_URL or NOTIFYCENTER_SECRET_KEY in .env is missing or wrong (https://… and sk_…)" >&2; exit 1; }
    notice_request GET "/v1/notifications?limit=1" || exit 1
    echo "notifycenter accepts the secret key, banners about youtube can be published"
    exit 0
fi

# only one run at a time
exec 9> "$STATE_DIR/lock"
flock -n 9 || exit 0

can_fix() { [[ "$MODE" != "--report" ]]; }

if check_containers; then
    report containers ok
else
    report containers fail "$MISSING_CONTAINERS"
fi

if check_disk; then
    report disk ok "$DISK_USAGE%"
else
    report disk fail "$DISK_USAGE%"
fi

api_ok=0
if check_api; then
    report api ok
    api_ok=1
elif can_fix && fix_api; then
    report api ok "" fixed
    api_ok=1
else
    report api fail
fi

warp_ok=0
if check_warp; then
    report warp ok
    warp_ok=1
elif can_fix && fix_warp; then
    report warp ok "" fixed
    warp_ok=1
else
    report warp fail
fi

if has_ytdlp; then
    if check_ytdlp; then
        report ytdlp ok
    elif can_fix && fix_ytdlp; then
        report ytdlp ok "" fixed
    else
        report ytdlp fail
    fi
fi

# youtube can only work when the api and warp do
if (( api_ok && warp_ok )); then
    YOUTUBE_FIX_TRIED=0
    TUNNEL_RESULTS=""
    TUNNEL_LOG=""
    REPLACED=""
    youtube_before="$(previous youtube)"
    check_youtube
    youtube_good="$YOUTUBE_WORKS"
    # only the second video working isn't an outage, but one tunnel may be
    # blocked: the two videos usually go through different ones
    if [[ -z "$YOUTUBE_ERROR" ]]; then
        report youtube ok
    elif can_fix && fix_youtube; then
        report youtube ok "" fixed
    elif (( YOUTUBE_WORKS )); then
        report youtube ok
    else
        details="${YOUTUBE_ERROR:+($YOUTUBE_ERROR)}"
        if (( YOUTUBE_FIX_TRIED )) && [[ "$(previous youtube)" == "ok" ]]; then
            details="$details"$'\n'"$(text youtube.unfixed)"
        fi
        report youtube fail "$details"

        # --report: what each tunnel says
        if [[ "$MODE" == "--report" ]] && blocked_tunnels; then
            while IFS= read -r line; do
                printf '%-11s %s\n' tunnel "$line"
            done <<< "$TUNNEL_RESULTS"
            [[ -n "$BLOCKED" ]] || tunnel_errors
        fi
    fi

    # the banner on the website is published by the second failed check in a
    # row, and taken down by the second good one: a single one could be a
    # hiccup, either way. a banner that's up is extended by any failed check
    if can_fix; then
        if [[ "$(previous youtube)" == "ok" ]]; then
            if (( youtube_good )) && [[ "$youtube_before" == "ok" ]]; then
                notice_archive
            fi
        elif [[ "$youtube_before" == "fail" || -s "$NOTICE" ]]; then
            notice_publish
        fi
    fi
fi

if [[ "$MODE" == "--report" && -s "$NOTICE" ]]; then
    printf '%-11s %s\n' website "shows a banner about youtube ($(cat "$NOTICE"))"
fi
