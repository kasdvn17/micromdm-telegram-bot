import { AuthTier, CommandDefinition } from "../../types/command.types";

/**
 * Nội dung help hiển thị các lệnh đang được hỗ trợ thực tế.
 * Không đưa các chi tiết triển khai hoặc lịch sử thay đổi vào /help.
 */
const HELP_TEXT = `📖 DANH SÁCH LỆNH

Quy ước: lệnh Emergency/Two-Factor đặt password ngay sau tên lệnh:
/lệnh <password> [tham số...]

── NORMAL ──

/focus on|off|status|remaining|extend <d>|cancel
/focus debug — xem nguồn nào đang giữ profile Focus
/focus <duration> — bật Focus theo thời lượng, vd /focus 90m
/focus lost <duration> — đưa điện thoại vào Lost Mode trong thời lượng, không có break, chỉ mở khóa khi xong session
/focus lost status — kiểm tra trạng thái Focus Lost Mode
/focus break [d] — cần 1 task AC; trong Sleep được 1 lần × 1 giờ (hoặc /focus off 1h)
/focus redo — làm mới trạng thái và redo gỡ profile nếu gặp lỗi trong phiên Sleep break 60p (giữ nguyên thời gian cũ)
/redo — alias của /focus redo
/focus off — cần 7 task/ngày; Sleep cần 3 task từ 22:00, trừ khi đã Focus off hôm đó
/focus schedule list
/focus schedule add <start> <end> [days]
/focus schedule enable|disable <id>
/focus schedule skip [id]
/focus blockadd <bundleId>
/focus blocklist
/focus blwadd <website>
/focus blwlist

/task add <problem> — chỉ nhận bài rating >= 1600
/task add contest <id|url> — thêm mọi bài đủ rating của một contest
/task add bulk <id|url>... [--atomic] — hỗ trợ dấu phẩy, chọn gắn chung tag sau khi thêm
/task list — chỉ xem task active
/task list all — xem cả task đã AC
/task list solved [tag] — bài đã AC, mới nhất trước + ngày giờ AC
/task list [all] [tag] — lọc theo tag tự tạo hoặc Codeforces tag
/task list archived [tag] — xem task đã archive
/task prioritize [id|url] — ghim một task cần làm trước
/task prioritize clear — bỏ task đang ghim
/task next — chọn tag + rating tối thiểu bằng nút bấm
/task next [tag] [min] [max] — chọn trực tiếp task đầu tiên phù hợp
/task shuffle [tag] [min] [max] — chọn ngẫu nhiên task phù hợp
/task suggest [tag] [min] [max] — gợi ý bài mới chưa AC
/task stats — thống kê tiến độ
/task tag add [tag] — tạo tag rồi chọn problem
/task tag edit [tag] — toggle tag trên toàn bộ problem
/task tag remove [tag] [id] — gỡ từng problem hoặc xóa tag toàn bộ
/task tag list — liệt kê từng problem và các tags
/task tagedit ... — cú pháp problem-first cũ
/task remove <id> — xóa task active
/task clear [tag] CONFIRM — xóa các task active
/task archive [id] — ẩn task đã AC nhưng giữ solvedAt
/task archive auto on|off|status
/task undo — hoàn tác thay đổi task gần nhất
/task status — tiến độ task, break và Focus off
/refresh [full|<thời gian>] — đồng bộ submission mới nhất (tự động add & AC bài >=1600), hoặc full để quét lại toàn bộ
/status — dashboard Focus, task, gate, break và thiết bị
/menu — dashboard có nút bấm
/devices — liệt kê thiết bị, xem primary/target
/device list — xem danh sách thiết bị
/device primary <1|2|tên|udid> — chọn thiết bị làm Primary
/device target <1|2|tên|udid> — đổi target sang thiết bị khác
/device rename <1|2> <tên mới> — đổi tên hiển thị thiết bị
/device add <udid> [tên] — thêm thiết bị thủ công
/device remove <1|2> — xóa thiết bị
/device sync — đồng bộ danh sách từ MicroMDM
/device info [target] — xem chi tiết thiết bị
/target [1|2|tên|udid|primary] — xem hoặc chuyển nhanh target device
(Mẹo: có thể thêm flag \`--target <1|2|tên>\` vào bất kỳ lệnh nào, vd: \`/lock <pass> --target 2\`)

/notify on|off|test
/quote on|off|now|status
/quote snooze <duration>
/quote quiet <start> <end>|off
/blacklist add <bundleId>
/blacklist list
/blacklist blwadd <website>
/blacklist blwlist
/aiblock list|add <website>|addapp <bundleId>|removeapp <bundleId>|sync — quản lý chặn web & app AI trên mọi thiết bị
/search <bundleId1> [bundleId2]...

/ping — kiểm tra bot
/health — uptime
/whoami — Telegram ID/username
/logs — log gần nhất
/history — lịch sử sự kiện gần nhất
/auth test <password> — kiểm tra Emergency Password
/help — xem danh sách lệnh

── EMERGENCY ──

/lock <password>
/restart <password>
/shutdown <password>
/unlock <password>
/playsound <password>
/battery <password> [realtime]
/location <password>
/deviceinfo <password> [realtime]
/devicestatus <password>
/lost <password> enable <phone> [footnote]
/lost <password> disable
/safe <password> on|off
/safe <password> blockadd|blockremove <bundleId>
/safe <password> blocklist
/securityinfo <password>
/networkinformation <password>
/wallpaper <password> <url-ảnh>
/refreshcellularplans <password>

/installapp <password> manifest <https-url>
/installapp <password> appstore <iTunesStoreID>
/listapps <password> [managed|all]
/removeapp <password> <bundleId>
/manageapp <password> enable|add <bundleId>|list

/profiles <password>
/installprofile <password> [filename] — gửi file/reply file profile hoặc chỉ định file trong data/
/removeprofile <password> <profileIdentifier>

── TWO-FACTOR ──

/api <password> <name> [params...]

Whitelist: Lock, Unlock, Restart, Shutdown, PlaySound, GetBattery,
GetLocation, GetDeviceInfo, EnableLostMode, DisableLostMode,
ListProfiles, RemoveProfile, GetActivationLockBypassCode, EraseDevice.

Shutdown, EnableLostMode, RemoveProfile, GetActivationLockBypassCode
và EraseDevice yêu cầu thêm CONFIRM ở cuối lệnh.`;

export function createHelpCommand(): CommandDefinition {
  return {
    name: "help",
    tier: AuthTier.Normal,
    handler: async (): Promise<string> => HELP_TEXT,
  };
}
