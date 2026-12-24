#!/bin/bash
# ==============================================================================
# MicroMDM LAPS & Remote Agent for macOS
# Quản lý tài khoản Admin, xoay mật khẩu, và nhận lệnh điều khiển từ Telegram Bot
# ==============================================================================

set -uo pipefail

CONF_FILE="/etc/micromdm-agent.conf"
if [[ -f "$CONF_FILE" ]]; then
    # shellcheck source=/dev/null
    source "$CONF_FILE"
fi

SERVER_URL="${SERVER_URL:-http://192.168.1.96:6364}"
API_KEY="${API_KEY:-}"
ADMIN_USER="${ADMIN_USER:-sysadmin}"
TARGET_USER="${TARGET_USER:-blamm01}"
KEYCHAIN_SERVICE="${KEYCHAIN_SERVICE:-LocalAdminLAPS}"
LOG_FILE="${LOG_FILE:-/var/log/laps-agent.log}"
STATE_DIR="/var/run/micromdm-laps"
LAST_ROTATE_FILE="$STATE_DIR/last_rotate.time"
ELEVATE_EXPIRE_FILE="$STATE_DIR/elevate.expire"
AGENT_VERSION="1.1.0"

mkdir -p "$STATE_DIR"
exec >> "$LOG_FILE" 2>&1

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

# 1. Thu thập thông tin thiết bị
SERIAL=$(ioreg -c IOPlatformExpertDevice -d 2 2>/dev/null | awk -F\" '/IOPlatformSerialNumber/{print $(NF-1)}')
if [[ -z "$SERIAL" ]]; then
    SERIAL=$(system_profiler SPHardwareDataType 2>/dev/null | awk '/Serial Number/ {print $4}')
fi
HOSTNAME=$(hostname -s 2>/dev/null || hostname)
IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "127.0.0.1")

# Kiểm tra xem user target (blamm01) có đang thuộc group admin không
IS_ADMIN="false"
if dseditgroup -o checkmember -m "$TARGET_USER" admin 2>/dev/null | grep -q "yes"; then
    IS_ADMIN="true"
fi

# 2. Kiểm tra quyền Admin tạm thời (Elevation expiration)
if [[ -f "$ELEVATE_EXPIRE_FILE" ]]; then
    EXPIRE_TIME=$(cat "$ELEVATE_EXPIRE_FILE")
    NOW=$(date +%s)
    if [[ "$NOW" -ge "$EXPIRE_TIME" ]]; then
        log "Quyền Admin tạm thời của $TARGET_USER đã hết hạn. Đang thu hồi quyền..."
        dseditgroup -o edit -d "$TARGET_USER" -t user admin 2>/dev/null || true
        rm -f "$ELEVATE_EXPIRE_FILE"
        IS_ADMIN="false"
        
        # Báo cáo về server
        curl -s -k -X POST "$SERVER_URL/api/laps/report" \
            -H "Authorization: Bearer $API_KEY" \
            -H "Content-Type: application/json" \
            -d "{\"type\":\"demote_result\",\"success\":true,\"output\":\"Quyền admin tạm thời của $TARGET_USER đã tự động hết hạn.\"}" >/dev/null || true
    fi
fi

# 3. Gửi Check-in lên Server
CHECKIN_PAYLOAD=$(cat <<EOF
{
  "serial": "$SERIAL",
  "hostname": "$HOSTNAME",
  "ip": "$IP",
  "adminUser": "$ADMIN_USER",
  "isTargetAdmin": $IS_ADMIN,
  "targetUser": "$TARGET_USER",
  "agentVersion": "$AGENT_VERSION"
}
EOF
)

CHECKIN_RESP=$(curl -s -k -X POST "$SERVER_URL/api/laps/checkin" \
    -H "Authorization: Bearer $API_KEY" \
    -H "Content-Type: application/json" \
    -d "$CHECKIN_PAYLOAD" 2>/dev/null || true)

if [[ -z "$CHECKIN_RESP" ]]; then
    log "Không thể kết nối đến server LAPS tại $SERVER_URL"
    exit 0
fi

if echo "$CHECKIN_RESP" | grep -q '"error"'; then
    log "LỖI từ server LAPS: $CHECKIN_RESP"
    exit 0
fi

log "Check-in thành công tới $SERVER_URL (blamm01 is admin: $IS_ADMIN)"

# 3.1. Báo cáo mật khẩu khởi tạo nếu chưa từng báo
INITIAL_REPORT_FLAG="$STATE_DIR/initial_reported.flag"
if [[ ! -f "$INITIAL_REPORT_FLAG" ]]; then
    CURR_PASS=$(security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$ADMIN_USER" -w /Library/Keychains/System.keychain 2>/dev/null || echo "")
    if [[ -n "$CURR_PASS" ]]; then
        log "Gửi mật khẩu khởi tạo của $ADMIN_USER lên server..."
        curl -s -k -X POST "$SERVER_URL/api/laps/report" \
            -H "Authorization: Bearer $API_KEY" \
            -H "Content-Type: application/json" \
            -d "{\"type\":\"initial_password\",\"success\":true,\"newPassword\":\"$CURR_PASS\"}" >/dev/null || true
        touch "$INITIAL_REPORT_FLAG"
    fi
fi

# 4. Kiểm tra xem có cần xoay mật khẩu không
DO_ROTATE=false
ACTION_ID=""

# Kiểm tra lệnh rotate từ server
if echo "$CHECKIN_RESP" | grep -q '"type":"rotate_now"'; then
    DO_ROTATE=true
    ACTION_ID=$(echo "$CHECKIN_RESP" | awk -F'"id":"' '{print $2}' | awk -F'"' '{print $1}')
fi

# Kiểm tra chu kỳ tự động (24h = 86400s)
NOW_TS=$(date +%s)
if [[ ! -f "$LAST_ROTATE_FILE" ]]; then
    echo "$NOW_TS" > "$LAST_ROTATE_FILE"
else
    LAST_ROTATE_TS=$(cat "$LAST_ROTATE_FILE" 2>/dev/null || echo 0)
    DIFF=$((NOW_TS - LAST_ROTATE_TS))
    if [[ "$DIFF" -ge 86400 ]]; then
        DO_ROTATE=true
    fi
fi

# Thực hiện xoay mật khẩu nếu cần
if [[ "$DO_ROTATE" == "true" ]]; then
    log "Bắt đầu quy trình xoay mật khẩu cho $ADMIN_USER..."
    
    # Lấy mật khẩu cũ từ System Keychain
    OLD_PASS=$(security find-generic-password -s "$KEYCHAIN_SERVICE" -a "$ADMIN_USER" -w /Library/Keychains/System.keychain 2>/dev/null || echo "")
    
    if [[ -z "$OLD_PASS" ]]; then
        log "LỖI: Không tìm thấy mật khẩu hiện tại trong System Keychain! Hãy kiểm tra cài đặt ban đầu."
        curl -s -k -X POST "$SERVER_URL/api/laps/report" \
            -H "Authorization: Bearer $API_KEY" \
            -H "Content-Type: application/json" \
            -d "{\"type\":\"rotate_result\",\"success\":false,\"error\":\"Không tìm thấy mật khẩu trong System Keychain\"}" >/dev/null || true
    else
        # Sinh mật khẩu ngẫu nhiên mạnh
        NEW_PASS=$(openssl rand -base64 24 | tr -dc 'a-zA-Z0-9!@#$%&*=' | head -c 20)
        
        # Đổi mật khẩu qua sysadminctl để giữ SecureToken
        ROTATE_OUTPUT=$(sysadminctl -adminUser "$ADMIN_USER" -adminPassword "$OLD_PASS" -resetPasswordFor "$ADMIN_USER" -newPassword "$NEW_PASS" 2>&1 || true)
        log "sysadminctl output: $ROTATE_OUTPUT"
        
        # Xác thực chắc chắn mật khẩu đã được đổi thành công trên hệ thống
        if dscl /Local/Default -authonly "$ADMIN_USER" "$NEW_PASS" >/dev/null 2>&1; then
            log "Đã đổi và xác thực mật khẩu $ADMIN_USER thành công."
            
            # Cập nhật System Keychain
            security add-generic-password -U -s "$KEYCHAIN_SERVICE" -a "$ADMIN_USER" -w "$NEW_PASS" /Library/Keychains/System.keychain 2>/dev/null || true
            echo "$NOW_TS" > "$LAST_ROTATE_FILE"
            
            # Báo cáo mật khẩu mới về Server
            curl -s -k -X POST "$SERVER_URL/api/laps/report" \
                -H "Authorization: Bearer $API_KEY" \
                -H "Content-Type: application/json" \
                -d "{\"actionId\":\"$ACTION_ID\",\"type\":\"rotate_result\",\"success\":true,\"newPassword\":\"$NEW_PASS\"}" >/dev/null || true
        else
            log "LỖI: sysadminctl đổi mật khẩu thất bại hoặc xác thực không khớp!"
            curl -s -k -X POST "$SERVER_URL/api/laps/report" \
                -H "Authorization: Bearer $API_KEY" \
                -H "Content-Type: application/json" \
                -d "{\"actionId\":\"$ACTION_ID\",\"type\":\"rotate_result\",\"success\":false,\"error\":\"Xác thực mật khẩu mới thất bại: $ROTATE_OUTPUT\"}" >/dev/null || true
        fi
    fi
fi

# 5. Xử lý các lệnh khác từ Server (Demote, Elevate, Exec)
if echo "$CHECKIN_RESP" | grep -q '"type":"demote"'; then
    ACTION_ID=$(echo "$CHECKIN_RESP" | awk -F'"id":"' '{print $2}' | awk -F'"' '{print $1}')
    log "Nhận lệnh hạ quyền $TARGET_USER xuống Standard User..."
    if dseditgroup -o edit -d "$TARGET_USER" -t user admin 2>/dev/null; then
        log "Đã hạ quyền $TARGET_USER thành công."
        curl -s -k -X POST "$SERVER_URL/api/laps/report" \
            -H "Authorization: Bearer $API_KEY" \
            -H "Content-Type: application/json" \
            -d "{\"actionId\":\"$ACTION_ID\",\"type\":\"demote_result\",\"success\":true}" >/dev/null || true
    else
        log "LỖI: Không thể gỡ $TARGET_USER khỏi admin group."
        curl -s -k -X POST "$SERVER_URL/api/laps/report" \
            -H "Authorization: Bearer $API_KEY" \
            -H "Content-Type: application/json" \
            -d "{\"actionId\":\"$ACTION_ID\",\"type\":\"demote_result\",\"success\":false,\"error\":\"dseditgroup failed\"}" >/dev/null || true
    fi
fi

if echo "$CHECKIN_RESP" | grep -q '"type":"elevate"'; then
    ACTION_ID=$(echo "$CHECKIN_RESP" | awk -F'"id":"' '{print $2}' | awk -F'"' '{print $1}')
    MINUTES=$(echo "$CHECKIN_RESP" | awk -F'"durationMinutes":' '{print $2}' | awk -F'[,}]' '{print $1}' | tr -dc '0-9')
    if [[ -z "$MINUTES" || "$MINUTES" -le 0 ]]; then
        MINUTES=30
    fi
    log "Nhận lệnh nâng quyền Admin tạm thời cho $TARGET_USER trong $MINUTES phút..."
    if dseditgroup -o edit -a "$TARGET_USER" -t user admin 2>/dev/null; then
        NOW=$(date +%s)
        EXPIRE=$((NOW + MINUTES * 60))
        echo "$EXPIRE" > "$ELEVATE_EXPIRE_FILE"
        log "Đã cấp quyền admin cho $TARGET_USER đến $(date -r "$EXPIRE")."
        curl -s -k -X POST "$SERVER_URL/api/laps/report" \
            -H "Authorization: Bearer $API_KEY" \
            -H "Content-Type: application/json" \
            -d "{\"actionId\":\"$ACTION_ID\",\"type\":\"elevate_result\",\"success\":true,\"output\":\"Đã cấp quyền Admin trong $MINUTES phút\"}" >/dev/null || true
    else
        log "LỖI: Không thể thêm $TARGET_USER vào admin group."
        curl -s -k -X POST "$SERVER_URL/api/laps/report" \
            -H "Authorization: Bearer $API_KEY" \
            -H "Content-Type: application/json" \
            -d "{\"actionId\":\"$ACTION_ID\",\"type\":\"elevate_result\",\"success\":false,\"error\":\"dseditgroup failed\"}" >/dev/null || true
    fi
fi

if echo "$CHECKIN_RESP" | grep -q '"type":"exec"'; then
    ACTION_ID=$(echo "$CHECKIN_RESP" | awk -F'"id":"' '{print $2}' | awk -F'"' '{print $1}')
    CMD=$(echo "$CHECKIN_RESP" | awk -F'"command":"' '{print $2}' | awk -F'"' '{print $1}')
    log "Nhận lệnh thực thi từ xa: $CMD"
    OUTPUT=$(eval "$CMD" 2>&1 || true)
    # Escape output cho JSON
    ESCAPED_OUTPUT=$(echo "$OUTPUT" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))' 2>/dev/null || echo "\"$OUTPUT\"")
    curl -s -k -X POST "$SERVER_URL/api/laps/report" \
        -H "Authorization: Bearer $API_KEY" \
        -H "Content-Type: application/json" \
        -d "{\"actionId\":\"$ACTION_ID\",\"type\":\"exec_result\",\"success\":true,\"output\":$ESCAPED_OUTPUT}" >/dev/null || true
fi

# 6. Quản lý Focus & AI Blocked Websites trên macOS qua /etc/hosts
if echo "$CHECKIN_RESP" | grep -qE '"focus"|"aiBlock"|"blacklistWebsites"'; then
    HOSTS_OUTPUT=$(python3 -c '
import sys, json, os, re, subprocess

try:
    resp = json.loads(sys.argv[1])
except Exception:
    sys.exit(0)

focus = resp.get("focus")
ai_block = resp.get("aiBlock")
blacklist_raw = resp.get("blacklistWebsites")
if focus is None and ai_block is None and blacklist_raw is None:
    sys.exit(0)

def normalize_domains(raw_list, with_social_aliases=False):
    domains = set()
    if not isinstance(raw_list, list):
        return domains
    for w in raw_list:
        if not isinstance(w, str):
            continue
        w = w.strip().lower()
        if not w:
            continue
        w = re.sub(r"^https?://", "", w)
        w = w.split("/")[0].split("?")[0].split("#")[0].split(":")[0]
        w = w.lstrip("*.")
        if not w:
            continue
        domains.add(w)
        if not w.startswith("www."):
            domains.add("www." + w)
        if with_social_aliases:
            if w == "x.com":
                domains.update(["api.x.com", "mobile.x.com", "m.x.com", "twitter.com", "www.twitter.com"])
            elif w == "tiktok.com":
                domains.update(["m.tiktok.com", "v.tiktok.com"])
    return domains

def format_block(begin_marker, end_marker, domains):
    if not domains:
        return []
    sorted_domains = sorted(domains)
    lines = ["\n" + begin_marker]
    for d in sorted_domains:
        lines.append(f"127.0.0.1\t{d}")
    for d in sorted_domains:
        lines.append(f"::1\t{d}")
    lines.append(end_marker + "\n")
    return lines

hosts_path = "/etc/hosts"
try:
    with open(hosts_path, "r", encoding="utf-8", errors="ignore") as f:
        content = f.read()
except Exception as e:
    print(f"LỖI đọc {hosts_path}: {e}")
    sys.exit(0)

# Xoá các khối quản lý cũ (nếu có)
cleaned = re.sub(
    r"\n*# BEGIN MICROMDM FOCUS BLOCKED WEBSITES[\s\S]*?# END MICROMDM FOCUS BLOCKED WEBSITES\n*",
    "\n",
    content
)
cleaned = re.sub(
    r"\n*# BEGIN MICROMDM AI BLOCKED WEBSITES[\s\S]*?# END MICROMDM AI BLOCKED WEBSITES\n*",
    "\n",
    cleaned
)
cleaned = re.sub(
    r"\n*# BEGIN MICROMDM BLACKLIST WEBSITES[\s\S]*?# END MICROMDM BLACKLIST WEBSITES\n*",
    "\n",
    cleaned
).strip() + "\n"

extra_blocks = []

focus_active = bool(focus.get("active", False)) if isinstance(focus, dict) else False
focus_raw = focus.get("websites", []) if isinstance(focus, dict) else []
focus_domains = normalize_domains(focus_raw, with_social_aliases=True) if focus_active else set()
extra_blocks.extend(format_block(
    "# BEGIN MICROMDM FOCUS BLOCKED WEBSITES",
    "# END MICROMDM FOCUS BLOCKED WEBSITES",
    focus_domains,
))

ai_raw = ai_block.get("websites", []) if isinstance(ai_block, dict) else []
ai_domains = normalize_domains(ai_raw, with_social_aliases=False)
extra_blocks.extend(format_block(
    "# BEGIN MICROMDM AI BLOCKED WEBSITES",
    "# END MICROMDM AI BLOCKED WEBSITES",
    ai_domains,
))

blacklist_list = blacklist_raw if isinstance(blacklist_raw, list) else []
blacklist_domains = normalize_domains(blacklist_list, with_social_aliases=False)
extra_blocks.extend(format_block(
    "# BEGIN MICROMDM BLACKLIST WEBSITES",
    "# END MICROMDM BLACKLIST WEBSITES",
    blacklist_domains,
))

new_content = cleaned.rstrip() + "\n" + "\n".join(extra_blocks) if extra_blocks else cleaned

if new_content != content:
    tmp_path = "/etc/hosts.tmp." + str(os.getpid())
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            f.write(new_content)
        os.chmod(tmp_path, 0o644)
        os.replace(tmp_path, hosts_path)
        subprocess.run(["dscacheutil", "-flushcache"], capture_output=True)
        subprocess.run(["killall", "-HUP", "mDNSResponder"], capture_output=True)
        focus_msg = f"Focus BẬT ({len(focus_raw)})" if (focus_active and focus_raw) else "Focus TẮT"
        ai_msg = f"AI BẬT ({len(ai_raw)})" if ai_raw else "AI TẮT"
        bl_msg = f"Blacklist BẬT ({len(blacklist_list)})" if blacklist_list else "Blacklist TẮT"
        print(f"Cập nhật /etc/hosts: {focus_msg}, {ai_msg}, {bl_msg}")
    except Exception as e:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        print(f"LỖI ghi {hosts_path}: {e}")
' "$CHECKIN_RESP" 2>&1 || true)
    if [[ -n "$HOSTS_OUTPUT" ]]; then
        log "$HOSTS_OUTPUT"
    fi
fi

# 7. Chặn ứng dụng AI desktop trên macOS theo Bundle ID
if echo "$CHECKIN_RESP" | grep -q '"aiBlock"'; then
    AIBLOCK_OUTPUT=$(python3 -c '
import sys, json, os, re, signal, plistlib, subprocess

try:
    resp = json.loads(sys.argv[1])
except Exception:
    sys.exit(0)

ai_block = resp.get("aiBlock")
if not ai_block:
    sys.exit(0)

raw_bundles = ai_block.get("bundleIds", [])
if not isinstance(raw_bundles, list):
    sys.exit(0)

blocked = {b.strip().lower() for b in raw_bundles if isinstance(b, str) and b.strip()}
if not blocked:
    sys.exit(0)

pids_to_kill = {}

# Cách 1: Quét process từ ps và đọc Info.plist của .app bundle
try:
    ps_out = subprocess.check_output(["ps", "-axo", "pid=,comm="], text=True, errors="ignore")
    cache = {}
    for line in ps_out.splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split(None, 1)
        if len(parts) < 2:
            continue
        pid_s, comm = parts
        if ".app/Contents/" in comm:
            app_dir = comm.split(".app/Contents/", 1)[0] + ".app"
            if app_dir not in cache:
                plist_path = os.path.join(app_dir, "Contents", "Info.plist")
                bid = ""
                try:
                    with open(plist_path, "rb") as f:
                        bid = str(plistlib.load(f).get("CFBundleIdentifier", "")).strip()
                except Exception:
                    pass
                cache[app_dir] = bid
            bid = cache[app_dir]
            if bid and bid.lower() in blocked:
                try:
                    pids_to_kill[int(pid_s)] = bid
                except ValueError:
                    pass
except Exception:
    pass

# Cách 2: Kiểm tra lsappinfo của console user đang đăng nhập (nếu có)
try:
    console_uid = os.stat("/dev/console").st_uid
    cmd = ["launchctl", "asuser", str(console_uid), "lsappinfo", "list"] if console_uid != 0 else ["lsappinfo", "list"]
    ls_out = subprocess.check_output(cmd, text=True, errors="ignore", stderr=subprocess.DEVNULL)
    current_bid = ""
    for line in ls_out.splitlines():
        m_bid = re.search(r"bundleID=\"([^\"]+)\"", line)
        if m_bid:
            current_bid = m_bid.group(1).strip()
        m_pid = re.search(r"\bpid\s*=\s*(\d+)", line)
        if m_pid and current_bid and current_bid.lower() in blocked:
            pids_to_kill[int(m_pid.group(1))] = current_bid
            current_bid = ""
except Exception:
    pass

for pid, bid in sorted(pids_to_kill.items()):
    if pid <= 1 or pid == os.getpid():
        continue
    try:
        os.kill(pid, signal.SIGKILL)
        print(f"Đã chặn (kill) AI desktop app trên macOS: {bid} (pid={pid})")
    except ProcessLookupError:
        pass
    except Exception as e:
        print(f"LỖI kill AI app {bid} (pid={pid}): {e}")
' "$CHECKIN_RESP" 2>&1 || true)
    if [[ -n "$AIBLOCK_OUTPUT" ]]; then
        log "$AIBLOCK_OUTPUT"
    fi
fi

# Tự động cập nhật StartInterval xuống 15 giây nếu đang là 120 giây
PLIST_FILE="/Library/LaunchDaemons/com.micromdm.laps-agent.plist"
if [[ -f "$PLIST_FILE" ]] && grep -q '<integer>120</integer>' "$PLIST_FILE"; then
    log "Cập nhật StartInterval trong $PLIST_FILE từ 120s xuống 15s..."
    sed -i '' 's/<integer>120<\/integer>/<integer>15<\/integer>/g' "$PLIST_FILE" 2>/dev/null || true
fi
