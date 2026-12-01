#!/usr/bin/env bash
set -euo pipefail

# Emergency script: chạy trực tiếp trên server để mở khóa (DisableLostMode)
# toàn bộ điện thoại (bỏ qua Mac) thông qua MicroMDM REST API khi bot bị bug/treo.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT_DIR/.env}"

if [[ -f "$ENV_FILE" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    if [[ "$line" == *=* ]]; then
      key="${line%%=*}"
      val="${line#*=}"
      key="${key%"${key##*[![:space:]]}"}"
      # Bỏ quote bao ngoài nếu có
      if [[ "$val" =~ ^\"(.*)\"$ ]]; then
        val="${BASH_REMATCH[1]}"
      elif [[ "$val" =~ ^\'(.*)\'$ ]]; then
        val="${BASH_REMATCH[1]}"
      fi
      # Chỉ gán nếu biến chưa được export sẵn trong môi trường
      if [[ -z "${!key+x}" ]]; then
        export "$key=$val"
      fi
    fi
  done < "$ENV_FILE"
fi

MICROMDM_URL="${MICROMDM_URL:-}"
MICROMDM_URL="${MICROMDM_URL%/}"
MICROMDM_API_KEY="${MICROMDM_API_KEY:-}"
MAC_DEVICE_UUID="${MAC_DEVICE_UUID:-}"
DEVICE_UUID="${DEVICE_UUID:-}"
DEVICES_FILE_PATH="${DEVICES_FILE_PATH:-$ROOT_DIR/data/devices.json}"
SCHEDULE_FILE_PATH="${SCHEDULE_FILE_PATH:-$ROOT_DIR/data/schedule.json}"

if [[ -z "$MICROMDM_URL" || -z "$MICROMDM_API_KEY" ]]; then
  echo "❌ Thiếu MICROMDM_URL hoặc MICROMDM_API_KEY (kiểm tra .env hoặc export biến môi trường)." >&2
  exit 1
fi

AUTH_HEADER="Authorization: Basic $(printf 'micromdm:%s' "$MICROMDM_API_KEY" | base64 | tr -d '\r\n')"

echo "🔍 Đang lấy danh sách thiết bị từ MicroMDM ($MICROMDM_URL)..."
MDM_DEVICES_JSON="$(curl -fsS -X POST "$MICROMDM_URL/v1/devices" \
  -H "$AUTH_HEADER" \
  -H "Content-Type: application/json" \
  -d '{}' 2>/dev/null || echo '{}')"

collect_phone_udids() {
  if command -v node >/dev/null 2>&1; then
    MDM_DEVICES_JSON="$MDM_DEVICES_JSON" \
    DEVICES_FILE_PATH="$DEVICES_FILE_PATH" \
    DEVICE_UUID="$DEVICE_UUID" \
    MAC_DEVICE_UUID="$MAC_DEVICE_UUID" \
    node -e '
      const fs = require("fs");
      const macUuid = (process.env.MAC_DEVICE_UUID || "").toLowerCase();
      const isMac = (d) => {
        const udid = String(d.udid || "").toLowerCase();
        if (macUuid && udid === macUuid) return true;
        const fields = [d.model, d.modelName, d.name, d.osVersion, d.product_name, d.productName, d.device_name];
        const text = fields.filter(Boolean).join(" ").toLowerCase();
        return /\bmac\b|macbook|imac|macos|osx|darwin/.test(text);
      };
      const map = new Map();
      const addList = (list) => {
        if (!Array.isArray(list)) return;
        for (const d of list) {
          if (!d || !d.udid) continue;
          const key = String(d.udid).toLowerCase();
          const prev = map.get(key) || {};
          map.set(key, { ...prev, ...d, udid: String(d.udid) });
        }
      };
      try {
        const mdm = JSON.parse(process.env.MDM_DEVICES_JSON || "{}");
        addList(Array.isArray(mdm) ? mdm : mdm.devices);
      } catch {}
      try {
        if (fs.existsSync(process.env.DEVICES_FILE_PATH)) {
          const local = JSON.parse(fs.readFileSync(process.env.DEVICES_FILE_PATH, "utf8"));
          addList(local.devices);
        }
      } catch {}
      if (process.env.DEVICE_UUID) {
        addList([{ udid: process.env.DEVICE_UUID, name: "Primary" }]);
      }
      for (const dev of map.values()) {
        if (!isMac(dev)) console.log(dev.udid);
      }
    '
  elif command -v python3 >/dev/null 2>&1; then
    MDM_DEVICES_JSON="$MDM_DEVICES_JSON" \
    DEVICES_FILE_PATH="$DEVICES_FILE_PATH" \
    DEVICE_UUID="$DEVICE_UUID" \
    MAC_DEVICE_UUID="$MAC_DEVICE_UUID" \
    python3 -c '
import json, os, re
mac_uuid = os.environ.get("MAC_DEVICE_UUID", "").lower()
def is_mac(d):
    udid = str(d.get("udid", "")).lower()
    if mac_uuid and udid == mac_uuid:
        return True
    fields = [d.get(k, "") for k in ("model", "modelName", "name", "osVersion", "product_name", "productName", "device_name")]
    text = " ".join(str(x) for x in fields if x).lower()
    return bool(re.search(r"\bmac\b|macbook|imac|macos|osx|darwin", text))
devices = {}
def add_list(lst):
    if not isinstance(lst, list): return
    for d in lst:
        if isinstance(d, dict) and d.get("udid"):
            k = str(d["udid"]).lower()
            merged = dict(devices.get(k, {}))
            merged.update(d)
            merged["udid"] = str(d["udid"])
            devices[k] = merged
try:
    mdm = json.loads(os.environ.get("MDM_DEVICES_JSON", "{}"))
    add_list(mdm if isinstance(mdm, list) else mdm.get("devices"))
except Exception:
    pass
try:
    p = os.environ.get("DEVICES_FILE_PATH", "")
    if p and os.path.exists(p):
        with open(p, "r", encoding="utf-8") as f:
            add_list(json.load(f).get("devices"))
except Exception:
    pass
if os.environ.get("DEVICE_UUID"):
    add_list([{"udid": os.environ["DEVICE_UUID"], "name": "Primary"}])
for dev in devices.values():
    if not is_mac(dev):
        print(dev["udid"])
'
  else
    echo "❌ Cần có node hoặc python3 để parse danh sách thiết bị." >&2
    exit 1
  fi
}

PHONE_UDIDS=()
while IFS= read -r udid; do
  [[ -n "$udid" ]] && PHONE_UDIDS+=("$udid")
done < <(collect_phone_udids)

if [[ ${#PHONE_UDIDS[@]} -eq 0 ]]; then
  echo "⚠️ Không tìm thấy điện thoại nào để unlock." >&2
  exit 1
fi

gen_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
  elif [[ -r /proc/sys/kernel/random/uuid ]]; then
    cat /proc/sys/kernel/random/uuid
  else
    node -e 'console.log(require("crypto").randomUUID())'
  fi
}

FAIL_COUNT=0
for udid in "${PHONE_UDIDS[@]}"; do
  cmd_uuid="$(gen_uuid)"
  payload="{\"udid\":\"$udid\",\"request_type\":\"DisableLostMode\",\"command_uuid\":\"$cmd_uuid\"}"
  echo "🔓 Đang gửi DisableLostMode cho điện thoại $udid (command_uuid=$cmd_uuid)..."
  http_code="$(curl -sS -o /tmp/micromdm_unlock_resp.txt -w "%{http_code}" \
    -X POST "$MICROMDM_URL/v1/commands" \
    -H "$AUTH_HEADER" \
    -H "Content-Type: application/json" \
    -d "$payload" || echo "000")"

  if [[ "$http_code" -ge 200 && "$http_code" -lt 300 ]]; then
    echo "   ✅ Đã queue DisableLostMode (HTTP $http_code). Đang gửi APNs push..."
    push_code="$(curl -sS -o /dev/null -w "%{http_code}" \
      -X GET "$MICROMDM_URL/push/$udid" \
      -H "$AUTH_HEADER" || echo "000")"
    echo "   📲 Push status: HTTP $push_code"
  else
    echo "   ❌ Lỗi queue DisableLostMode cho $udid (HTTP $http_code): $(cat /tmp/micromdm_unlock_resp.txt 2>/dev/null || true)" >&2
    FAIL_COUNT=$((FAIL_COUNT + 1))
  fi
done
rm -f /tmp/micromdm_unlock_resp.txt

# Xoá trạng thái lostFocus trong schedule.json (nếu có) để bot không giữ state cũ khi khởi động lại
if [[ -f "$SCHEDULE_FILE_PATH" ]] && command -v node >/dev/null 2>&1; then
  SCHEDULE_FILE_PATH="$SCHEDULE_FILE_PATH" node -e '
    const fs = require("fs");
    const p = process.env.SCHEDULE_FILE_PATH;
    try {
      const data = JSON.parse(fs.readFileSync(p, "utf8"));
      if (data && data.lostFocus) {
        delete data.lostFocus;
        fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n", "utf8");
        console.log("🧹 Đã dọn trạng thái lostFocus trong " + p);
      }
    } catch {}
  '
fi

if [[ "$FAIL_COUNT" -gt 0 ]]; then
  echo "⚠️ Hoàn tất với $FAIL_COUNT lỗi." >&2
  exit 1
fi

echo "✅ Đã gửi lệnh mở khóa Lost Mode cho toàn bộ ${#PHONE_UDIDS[@]} điện thoại."
