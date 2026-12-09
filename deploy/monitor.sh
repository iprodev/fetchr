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
# fixes: restarts a stuck api, warp or yt-dlp, and when youtube blocks warp's
# ip, lightwarp gives tunnel 1 a new account, which comes with a new ip (up
# to 3 times, then again at most every 15 minutes while youtube still fails).
# while youtube still fails, the website shows a banner about it (with
# notifycenter, see NOTIFYCENTER_* in .env).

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
DISK_LIMIT="${DISK_LIMIT:-90}"

compose() { docker compose "$@"; }
log() { echo "$(date -Is) $*"; }

# ------------------------------------------------------------ messages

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
            youtube.fixed) echo "🔧 یوتیوب IP تونل ۱ WARP را بلاک کرده بود. LightWarp به این تونل حساب جدیدی با IP جدید داد. دانلود از یوتیوب دوباره کار می‌کند." ;;
            youtube.unfixed) echo "حساب جدید برای تونل ۱ WARP هم کمکی نکرد. هر ۱۵ دقیقه دوباره امتحان می‌شود. لاگ‌ها را بررسی کنید: docker compose logs api warp youtube-pot" ;;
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
            youtube.fixed) echo "🔧 youtube had blocked the ip of warp's tunnel 1. lightwarp gave the tunnel a new account with a new ip. youtube downloads work again." ;;
            youtube.unfixed) echo "new accounts for warp's tunnel 1 didn't help, it's tried again every 15 minutes. check the logs: docker compose logs api warp youtube-pot" ;;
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

# asks the api for a youtube video and downloads the start of the file,
# which is where blocks show up (getting the info alone often still works)
check_youtube() {
    local response url
    response="$(curl -s --max-time 60 "http://127.0.0.1:$API_PORT/" \
        -H "accept: application/json" -H "content-type: application/json" \
        -d "{\"url\":\"$YOUTUBE_URL\",\"downloadMode\":\"audio\",\"audioFormat\":\"best\",\"alwaysProxy\":true}" 2>/dev/null)"

    url="$(printf '%s' "$response" | grep -oE '"url":"[^"]+"' | head -n1 | cut -d'"' -f4)"
    if [[ -z "$url" ]]; then
        YOUTUBE_ERROR="$(printf '%s' "$response" | grep -oE '"code":"[^"]+"' | cut -d'"' -f4)"
        return 1
    fi

    # the tunnel is fetched locally instead of through the public domain
    url="http://127.0.0.1:$API_PORT/${url#*://*/}"
    local bytes
    bytes="$(curl -s --max-time 60 "$url" 2>/dev/null | head -c 200000 | wc -c)"
    if (( bytes < 10000 )); then
        YOUTUBE_ERROR="download returned $bytes bytes"
        return 1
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
    # wait_for check seconds
    local deadline=$(( $(date +%s) + $2 ))
    while (( $(date +%s) < deadline )); do
        "$1" && return 0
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

# youtube blocks an ip with a bot check (error.api.youtube.login). the api
# already tries its other tunnels then (and asks lightwarp for new accounts),
# so this means none of them worked. a new warp account comes with a new ip,
# so tunnel 1 gets one from lightwarp, and youtube is checked again. the
# other accounts are kept
fix_youtube() {
    [[ "$YOUTUBE_ERROR" == "error.api.youtube.login" ]] || return 1
    recently youtube 900 && return 1
    mark_fix youtube
    YOUTUBE_FIX_TRIED=1

    local attempt
    for attempt in 1 2 3; do
        log "youtube blocks tunnel 1's ip, new warp account ($attempt/3): $(compose exec -T warp lightwarp replace 1 2>&1 | tail -n1)"
        wait_for check_warp 60 || continue
        check_youtube && return 0
        [[ "$YOUTUBE_ERROR" == "error.api.youtube.login" ]] || return 1
    done
    return 1
}

# ------------------------------------------------------------ notice on the website

# while youtube downloads don't work, the website shows a banner about it.
# it's published through notifycenter (NOTIFYCENTER_URL and
# NOTIFYCENTER_SECRET_KEY in .env, nothing happens without them) when a
# second check in a row fails, and archived when youtube works again. it
# ends by itself after a day unless it's extended, so it doesn't stay up when
# the monitor stops. the secret key is sent in a header that curl reads from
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
# NOTICE_BODY and its http status in NOTICE_STATUS, fails unless it's 2xx
notice_request() {
    local url response
    url="$(env_get NOTIFYCENTER_URL)"; url="${url%/}"
    response="$(curl -s --max-time 20 -X "$1" "$url$2" \
        -H @<(printf 'Authorization: Bearer %s\n' "$(env_get NOTIFYCENTER_SECRET_KEY)") \
        -H "content-type: application/json" \
        ${4:+-H "Idempotency-Key: $4"} \
        ${3:+--data-binary "$3"} \
        -w $'\n%{http_code}' 2>/dev/null)"
    NOTICE_STATUS="${response##*$'\n'}"
    NOTICE_BODY="${response%$'\n'*}"
    if [[ "$NOTICE_STATUS" != 2?? ]]; then
        local error
        error="$(printf '%s' "$NOTICE_BODY" | grep -oE '"message":"[^"]*"' | head -n1 | cut -d'"' -f4)"
        log "notifycenter: $1 $2 failed (${NOTICE_STATUS/#000/no answer}${error:+: $error})"
        return 1
    fi
}

notice_expiry() { date -u -d "+1 day" +%Y-%m-%dT%H:%M:%SZ; }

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
        if notice_request PATCH "/v1/notifications/$id" "{\"endsAt\":\"$(notice_expiry)\"}" \
            || [[ "$NOTICE_STATUS" == 404 ]]; then
            # a banner deleted in notifycenter isn't published again in this outage
            touch "$NOTICE"
        fi
        return 0
    fi

    # every try of one outage uses the same idempotency key, so a request
    # whose answer got lost doesn't make a second banner
    [[ -s "$NOTICE.key" ]] || echo "fetchr-monitor-youtube-$(date +%s)-$RANDOM" > "$NOTICE.key"
    notice_request POST /v1/notifications "$(notice_youtube)" "$(cat "$NOTICE.key")" || return 0
    id="$(printf '%s' "$NOTICE_BODY" | grep -oE '"id":"[A-Za-z0-9_-]+"' | head -n1 | cut -d'"' -f4)"
    [[ -n "$id" ]] || { log "notifycenter: no id in the answer"; return 0; }
    echo "$id" > "$NOTICE"
    rm -f "$NOTICE.key"
    log "notifycenter: the website shows a banner about youtube ($id)"
}

notice_archive() {
    [[ -s "$NOTICE" || -s "$NOTICE.key" ]] || return 0
    notice_on || return 0
    if [[ ! -s "$NOTICE" ]]; then
        # the banner may have been made without its id reaching us: the same
        # idempotency key gives its id (or makes it, and it's archived below)
        notice_request POST /v1/notifications "$(notice_youtube)" "$(cat "$NOTICE.key")" || return 0
        printf '%s' "$NOTICE_BODY" | grep -oE '"id":"[A-Za-z0-9_-]+"' | head -n1 | cut -d'"' -f4 > "$NOTICE"
        [[ -s "$NOTICE" ]] || return 0
    fi

    local id
    id="$(cat "$NOTICE")"
    if notice_request POST "/v1/notifications/$id/archive" || [[ "$NOTICE_STATUS" == 404 ]]; then
        rm -f "$NOTICE" "$NOTICE.key"
        log "notifycenter: the banner about youtube is archived ($id)"
    fi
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
    YOUTUBE_ERROR=""
    YOUTUBE_FIX_TRIED=0
    youtube_before="$(previous youtube)"
    if check_youtube; then
        report youtube ok
    elif can_fix && fix_youtube; then
        report youtube ok "" fixed
    else
        details="${YOUTUBE_ERROR:+($YOUTUBE_ERROR)}"
        if (( YOUTUBE_FIX_TRIED )) && [[ "$(previous youtube)" == "ok" ]]; then
            details="$details"$'\n'"$(text youtube.unfixed)"
        fi
        report youtube fail "$details"
    fi

    # the banner on the website (a single failed check could be a hiccup)
    if can_fix; then
        if [[ "$(previous youtube)" == "ok" ]]; then
            notice_archive
        elif [[ "$youtube_before" == "fail" ]]; then
            notice_publish
        fi
    fi
fi

if [[ "$MODE" == "--report" && -s "$NOTICE" ]]; then
    printf '%-11s %s\n' website "shows a banner about youtube ($(cat "$NOTICE"))"
fi
