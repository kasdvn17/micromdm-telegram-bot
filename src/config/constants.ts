import path from "path";

/**
 * Hằng số & cấu hình không nhạy cảm (khác secrets.ts).
 * Toàn bộ đều có thể override qua biến môi trường; nếu không set,
 * dùng default trong file này.
 */
export interface AppConstants {
  /** Thư mục data/ gốc - dùng để resolve file bất kỳ do người dùng chỉ định
   *  (vd /installprofile <filename> tìm trong đây), tránh mỗi chỗ tự path.resolve riêng. */
  dataDir: string;

  /** IANA timezone dùng thống nhất cho schedule, Sleep và Codeforces daily gates. */
  timeZone: string;

  /** UDID của chiếc iPhone duy nhất hoặc mặc định ban đầu mà bot điều khiển */
  deviceUUID: string;

  /** UDID của máy Mac (nếu muốn chỉ định rõ, ngoài việc bot tự động nhận diện từ MicroMDM/LAPS) */
  macDeviceUUID?: string;

  /** Đường dẫn file JSON lưu danh sách thiết bị quản lý (devices.json) */
  devicesFilePath: string;

  /** Chu kỳ poll battery/location/deviceinfo để cache (ms) */
  deviceInfoPollIntervalMs: number;

  /** Chu kỳ gửi một câu danh ngôn qua Telegram (mặc định 1 giờ). */
  quoteIntervalMs: number;

  /**
   * Chu kỳ poll location + heartbeat khi /mark lost đang bật (ms).
   * Yêu cầu: phải nhỏ hơn 2 phút (120_000ms).
   */
  markLostPollIntervalMs: number;

  /** Thư mục chứa log file (rotate theo ngày) */
  logDir: string;

  /** Đường dẫn file lưu event history */
  historyFilePath: string;

  /** Codeforces handle được dùng để kiểm tra task của tài khoản Telegram chính. */
  codeforcesHandle?: string;

  /** Đường dẫn file lưu task Codeforces theo Telegram user ID. */
  codeforcesTasksFilePath: string;

  /** Đường dẫn file lưu focus schedule (duration-based + recurring) */
  scheduleFilePath: string;

  /** Đường dẫn file lưu danh sách blacklist app */
  blacklistFilePath: string;

  /** Đường dẫn file JSON chứa Bundle ID cho Focus Mode (RestrictedApplications) */
  restrictedAppsFilePath: string;

  /** Đường dẫn file JSON chứa Bundle ID riêng cho Safe Mode (data/sensitive_apps.json),
   *  độc lập với danh sách của Focus Mode - dùng khi cho người khác mượn máy. */
  sensitiveAppsFilePath: string;

  /** Đường dẫn file JSON chứa danh sách website bị chặn cho Focus Mode (data/focus-websites.json) */
  focusWebsitesFilePath: string;

  /** Đường dẫn file JSON chứa danh sách website bị chặn cho Blacklist (data/blacklist-websites.json) */
  blacklistWebsitesFilePath: string;

  /** Đường dẫn file JSON chứa danh sách website AI luôn bị chặn trên mọi thiết bị (data/ai-websites.json) */
  aiWebsitesFilePath: string;

  /**
   * Đường dẫn file .plist (mobileconfig XML) chứa profile MẶC ĐỊNH tự động
   * cài khi phát hiện enrollment mới. Lưu ra file thay vì hardcode trong code
   * để chỉnh sửa nội dung profile không cần đụng vào source/rebuild.
   */
  defaultProfilePlistPath: string;

  /** Đường dẫn file lưu hash raw_payload check-in gần nhất theo UDID (lọc heartbeat) */
  checkinStateFilePath: string;

  /** Đường dẫn file lưu trạng thái LAPS (laps-state.json) */
  lapsStateFilePath: string;

  /**
   * Port HTTP server nội bộ lắng nghe webhook từ MicroMDM (--webhook-url trỏ vào đây).
   * MicroMDM gửi mọi sự kiện (Enrollment, CheckIn, Acknowledge/CommandResult, CheckOut)
   * qua webhook này thay vì trả về đồng bộ trong response HTTP ban đầu.
   */
  webhookPort: number;

  /** URL path duy nhất chấp nhận webhook MicroMDM. */
  webhookPath: string;

  /**
   * Timeout (ms) khi chờ kết quả một command cần phản hồi đồng bộ-giả
   * (vd: DeviceInformation, DeviceLocation) thông qua webhook Acknowledge.
   * Nếu quá thời gian này mà chưa nhận được Acknowledge, coi như command đã queued
   * nhưng chưa xác nhận (device có thể đang offline).
   */
  commandResultTimeoutMs: number;
}

const DEFAULT_DEVICE_INFO_POLL_INTERVAL_MS = 60 * 60 * 1000; // 1 tiếng
const DEFAULT_MARK_LOST_POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 phút
const DEFAULT_QUOTE_INTERVAL_MS = 60 * 60 * 1000; // 1 tiếng

const DATA_DIR = path.resolve(process.cwd(), "data");

function parseIntEnv(value: string | undefined, fallback: number): number {
  if (!value || value.trim().length === 0) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConstants(env: NodeJS.ProcessEnv = process.env): AppConstants {
  const deviceUUID = env.DEVICE_UUID?.trim();
  if (!deviceUUID) {
    throw new Error(
      "[config/constants] Thiếu biến môi trường bắt buộc: DEVICE_UUID."
    );
  }

  const markLostPollIntervalMs = parseIntEnv(
    env.MARK_LOST_POLL_INTERVAL_MS,
    DEFAULT_MARK_LOST_POLL_INTERVAL_MS
  );
  const configuredWebhookPath = env.WEBHOOK_PATH?.trim() || "/webhook/micromdm";
  const webhookPath = configuredWebhookPath.startsWith("/")
    ? configuredWebhookPath
    : `/${configuredWebhookPath}`;
  const timeZone = env.BOT_TIMEZONE?.trim() || "Asia/Ho_Chi_Minh";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
  } catch {
    throw new Error(`[config/constants] BOT_TIMEZONE không hợp lệ: ${timeZone}`);
  }

  return {
    dataDir: DATA_DIR,
    timeZone,
    deviceUUID,
    macDeviceUUID: env.MAC_DEVICE_UUID?.trim() || env.MAC_UDID?.trim() || undefined,
    devicesFilePath:
      env.DEVICES_FILE_PATH?.trim() || path.join(DATA_DIR, "devices.json"),
    deviceInfoPollIntervalMs: parseIntEnv(
      env.DEVICE_INFO_POLL_INTERVAL_MS,
      DEFAULT_DEVICE_INFO_POLL_INTERVAL_MS
    ),
    quoteIntervalMs: parseIntEnv(env.QUOTE_INTERVAL_MS, DEFAULT_QUOTE_INTERVAL_MS),
    markLostPollIntervalMs,
    logDir: env.LOG_DIR?.trim() || path.join(DATA_DIR, "logs"),
    historyFilePath:
      env.HISTORY_FILE_PATH?.trim() || path.join(DATA_DIR, "history.json"),
    codeforcesHandle: env.CODEFORCES_HANDLE?.trim() || undefined,
    codeforcesTasksFilePath:
      env.CODEFORCES_TASKS_FILE_PATH?.trim() || path.join(DATA_DIR, "codeforces-tasks.json"),
    scheduleFilePath:
      env.SCHEDULE_FILE_PATH?.trim() || path.join(DATA_DIR, "schedule.json"),
    blacklistFilePath:
      env.BLACKLIST_FILE_PATH?.trim() || path.join(DATA_DIR, "blacklist.json"),
    restrictedAppsFilePath:
      env.RESTRICTED_APPS_FILE_PATH?.trim() ||
      path.join(DATA_DIR, "restricted-apps.json"),
    sensitiveAppsFilePath:
      env.SENSITIVE_APPS_FILE_PATH?.trim() || path.join(DATA_DIR, "sensitive_apps.json"),
    focusWebsitesFilePath:
      env.FOCUS_WEBSITES_FILE_PATH?.trim() || path.join(DATA_DIR, "focus-websites.json"),
    blacklistWebsitesFilePath:
      env.BLACKLIST_WEBSITES_FILE_PATH?.trim() || path.join(DATA_DIR, "blacklist-websites.json"),
    aiWebsitesFilePath:
      env.AI_WEBSITES_FILE_PATH?.trim() || path.join(DATA_DIR, "ai-websites.json"),
    defaultProfilePlistPath:
      env.DEFAULT_PROFILE_PLIST_PATH?.trim() || path.join(DATA_DIR, "default.plist"),
    checkinStateFilePath:
      env.CHECKIN_STATE_FILE_PATH?.trim() || path.join(DATA_DIR, "checkin-state.json"),
    lapsStateFilePath:
      env.LAPS_STATE_FILE_PATH?.trim() || path.join(DATA_DIR, "laps-state.json"),
    webhookPort: parseIntEnv(env.WEBHOOK_PORT, 6364),
    webhookPath,
    commandResultTimeoutMs: parseIntEnv(env.COMMAND_RESULT_TIMEOUT_MS, 30_000),
  };
}
