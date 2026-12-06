import { DeviceCommands } from "../micromdm/deviceCommands";
import { FocusScheduler } from "../scheduler/focusScheduler";
import { EventBus } from "../events/eventBus";
import { SafeModeServiceApi } from "./safeModeService";
import {
  buildRestrictedAppsProfile,
  buildMacOsFocusProfile,
  FOCUS_PROFILE_IDENTIFIER,
} from "../profiles/profileBuilder";
import { loadFocusBundleIds, addFocusBundleId, removeFocusBundleId, loadFocusWebsites, addFocusWebsite, removeFocusWebsite } from "../profiles/restrictedApps";
import { ValidationError } from "../utils/errors";
import { formatDuration } from "../utils/time";
import { FocusSchedule, SleepUnlockStatus } from "../types/scheduler.types";
import { DeviceManagerServiceApi, isMacDevice } from "./deviceManagerService";
import { LapsServiceApi } from "./lapsService";
import { getLogger } from "../utils/logger";

export interface FocusDisableResult {
  sleepModeDisabled: boolean;
  focusStillActive: boolean;
}

export interface LostFocusStatus {
  active: boolean;
  remainingMs: number | null;
  endAt?: string;
  startedAt?: string;
  deviceUdids: string[];
}

export interface FocusStatus {
  active: boolean;
  remainingMs: number | null;
  /** true nếu hiện tại đang trong khung giờ 1 recurring schedule (bất kể break) */
  withinSchedule: boolean;
  /** true nếu Sleep Mode đang có hiệu lực (chưa được mở khóa và tắt trong phiên này) */
  withinSleep: boolean;
  onBreak: boolean;
  breakRemainingMs: number | null;
  sleepUnlock: SleepUnlockStatus;
  lostFocus?: LostFocusStatus;
}

export interface FocusOwnershipDebug {
  manual: boolean;
  duration: boolean;
  recurring: boolean;
  sleep: boolean;
  breakActive: boolean;
  safeMode: boolean;
  profileRequired: boolean;
}

export interface FocusServiceApi {
  enable(durationMs?: number): Promise<void>;
  /** `unlockedForToday` chỉ được truyền true sau khi Codeforces gate xác nhận đủ điều kiện. */
  disable(unlockedForToday?: boolean): Promise<FocusDisableResult>;
  status(): FocusStatus;
  extend(ms: number): Promise<void>;
  cancel(): Promise<void>;
  /** /focus break <time> - tạm ngưng Focus trong lúc đang ở khung giờ recurring active */
  breakFocus(ms: number): Promise<void>;
  /** /focus redo (hoặc /redo) - làm mới trạng thái và gửi lại lệnh gỡ profile trong phiên break hoặc schedule skip (giữ nguyên thời gian) */
  redoBreak(): Promise<{
    breakType: "sleep" | "regular" | "schedule-skip";
    remainingMs: number;
    breakUntil?: string;
    scheduleId?: string;
  }>;
  /** Số lần / tổng thời gian break CÒN LẠI trong hôm nay (sau giới hạn 4 lần / 1 giờ) */
  breakUsageRemainingToday(): { breaksRemaining: number; totalMsRemaining: number };
  recordSleepAcceptedTasks(acceptedAtValues: readonly string[]): SleepUnlockStatus;
  /** /focus schedule skip [scheduleId] - bỏ qua occurrence của schedule HÔM NAY */
  skipToday(scheduleId?: string, now?: Date): Promise<FocusSchedule>;
  listSchedules(): FocusSchedule[];
  addRecurringSchedule(daysOfWeek: number[], startTime: string, endTime: string): FocusSchedule;
  enableRecurring(scheduleId: string): void;
  disableRecurring(scheduleId: string): void;
  /** Trả về true nếu profile được đẩy xuống máy NGAY (Focus/Safe Mode đang bật),
   *  false nếu chỉ lưu vào danh sách để áp dụng ở lần bật Focus kế tiếp. */
  addBlockApplication(bundleId: string): Promise<boolean>;
  removeBlockApplication(bundleId: string): Promise<boolean>;
  listBlockApplications(): Promise<string[]>;
  /** /focus blwadd|blwremove|blwlist - chặn website, dùng CHUNG profile Focus
   *  (thêm payload Web Content Filter vào cùng profile với app restriction) */
  addBlockWebsite(url: string): Promise<boolean>;
  removeBlockWebsite(url: string): Promise<boolean>;
  listBlockWebsites(): Promise<string[]>;
  /**
   * Chỉ dùng nội bộ bởi main.ts (wiring FocusScheduler's onRecurringTrigger/
   * onBreakExpire) - KHÔNG expose qua Telegram command. Bỏ qua guard "đang
   * trong schedule" vì chính scheduler mới là nguồn gọi các hàm này.
   */
  scheduleActivate(): Promise<void>;
  scheduleDeactivate(): Promise<void>;
  /**
   * Giống scheduleActivate/scheduleDeactivate (cài/gỡ CÙNG profile Focus,
   * bỏ qua guard) nhưng publish event RIÊNG (focus.sleep.enabled/disabled)
   * để notify hiển thị message riêng cho Sleep Mode thay vì lẫn với message
   * "Focus mode: BẬT/TẮT" chung chung. Chỉ dùng bởi main.ts wiring
   * onSleepTrigger.
   */
  sleepActivate(): Promise<void>;
  sleepDeactivate(): Promise<void>;
  /**
   * true nếu Focus profile đang thực sự cần thiết trên máy VÌ MỘT LÝ DO NÀO
   * KHÁC NGOÀI Sleep Mode (manual/duration/recurring schedule). Dùng bởi
   * main.ts khi Sleep Mode kết thúc (05:00): chỉ gỡ profile nếu hàm này trả
   * false, tránh tắt nhầm Focus nếu vẫn đang bật vì lý do khác.
   */
  isFocusActiveNow(): boolean;
  debugOwnership(): FocusOwnershipDebug;
  /** Đưa điện thoại (chỉ điện thoại, không macOS) vào Lost Mode trong durationMs, không có break, chỉ mở khóa khi hết session. */
  enableLostFocus(durationMs: number): Promise<{ endAt: string; deviceNames: string[] }>;
  /** Nội bộ: gọi bởi FocusScheduler khi phiên Focus Lost Mode hết hạn. */
  lostFocusDeactivate(deviceUdids: string[]): Promise<void>;
}

export function createFocusService(
  deviceCommands: DeviceCommands,
  scheduler: FocusScheduler,
  restrictedAppsFilePath: string,
  focusWebsitesFilePath: string,
  safeModeService: SafeModeServiceApi,
  bus: EventBus,
  deviceManager?: DeviceManagerServiceApi,
  lapsService?: LapsServiceApi,
  macDeviceUUID?: string
): FocusServiceApi {
  let manuallyActive = false; // bật không kèm duration (không có endAt)

  const currentOwners = (): string[] => [
    ...(manuallyActive ? ["manual"] : []),
    ...(scheduler.activeDurationSchedule() ? ["duration"] : []),
    ...(scheduler.isWithinScheduleWindowToday() && !scheduler.isOnBreak() ? ["recurring"] : []),
    ...(scheduler.isWithinSleepWindow() ? ["sleep"] : []),
  ];

  const getDeviceCmd = (udid: string): {
    installProfile(payload: string, expectedIdentifier?: string): Promise<unknown>;
    removeProfile(identifier: string): Promise<unknown>;
    enableLostMode?(phone: string, message?: string): Promise<unknown>;
    disableLostMode?(): Promise<unknown>;
  } => {
    if (typeof deviceCommands.forDevice === "function") {
      return deviceCommands.forDevice(udid);
    }
    return deviceCommands;
  };

  const installFocusProfile = async (
    reason = "state-change",
    pendingOwner?: "manual" | "duration"
  ): Promise<void> => {
    const bundleIds = loadFocusBundleIds(restrictedAppsFilePath);
    const websites = loadFocusWebsites(focusWebsitesFilePath);
    const lapsSerial = lapsService?.getStatus().serialNumber;

    const allDevices = deviceManager ? deviceManager.listDevices() : [];
    const targetDevices = allDevices.length > 0
      ? allDevices
      : [{ udid: deviceCommands.deviceUUID || "default", name: "Default" }];

    for (const dev of targetDevices) {
      const isMac = isMacDevice(dev, lapsSerial, macDeviceUUID);
      const cmd = getDeviceCmd(dev.udid);

      try {
        if (isMac) {
          // macOS: chỉ cài web filter (không chặn app)
          if (websites.length > 0) {
            const macProfile = buildMacOsFocusProfile({
              identifier: FOCUS_PROFILE_IDENTIFIER,
              displayName: "Focus Mode",
              blockedWebsites: websites,
            });
            getLogger().info("[focusService] Đang đẩy profile Focus web filter xuống macOS", {
              udid: dev.udid,
              name: dev.name,
              websiteCount: websites.length,
            });
            await cmd.installProfile(macProfile, FOCUS_PROFILE_IDENTIFIER);
          } else {
            await cmd.removeProfile(FOCUS_PROFILE_IDENTIFIER).catch(() => undefined);
          }
        } else {
          // iOS / Phone: cài profile chặn cả app + website
          const profile = buildRestrictedAppsProfile({
            identifier: FOCUS_PROFILE_IDENTIFIER,
            displayName: "Focus Mode",
            restrictedBundleIds: bundleIds,
            blockedWebsites: websites,
          });
          getLogger().info("[focusService] Đang đẩy profile Focus xuống iOS", {
            udid: dev.udid,
            name: dev.name,
            bundleIdCount: bundleIds.length,
            websiteCount: websites.length,
          });
          await cmd.installProfile(profile, FOCUS_PROFILE_IDENTIFIER);
        }
      } catch (err) {
        getLogger().warn("[focusService] Không thể cài profile Focus xuống thiết bị (máy có thể đang offline/sleep)", {
          udid: dev.udid,
          name: dev.name,
          error: (err as Error).message,
        });
      }
    }

    bus.publish({ type: "profile.installed", identifier: FOCUS_PROFILE_IDENTIFIER });

    const owners = currentOwners();
    if (pendingOwner && !owners.includes(pendingOwner)) owners.push(pendingOwner);
    bus.publish({ type: "focus.profile.decision", action: "install", reason, owners });

    // Cập nhật trạng thái Focus cho LAPS Agent (để chặn trên macOS qua /etc/hosts)
    if (lapsService) {
      lapsService.setFocusState(true, websites);
    }
  };

  const removeFocusProfile = async (reason = "state-change"): Promise<void> => {
    const allDevices = deviceManager ? deviceManager.listDevices() : [];
    const targetDevices = allDevices.length > 0
      ? allDevices
      : [{ udid: deviceCommands.deviceUUID || "default", name: "Default" }];

    for (const dev of targetDevices) {
      const cmd = getDeviceCmd(dev.udid);
      try {
        getLogger().info("[focusService] Đang gỡ profile Focus khỏi thiết bị", {
          udid: dev.udid,
          name: dev.name,
        });
        await cmd.removeProfile(FOCUS_PROFILE_IDENTIFIER);
      } catch (err) {
        getLogger().warn("[focusService] Không thể gỡ profile Focus khỏi thiết bị (máy có thể đang offline/sleep)", {
          udid: dev.udid,
          name: dev.name,
          error: (err as Error).message,
        });
      }
    }

    bus.publish({ type: "profile.removed", identifier: FOCUS_PROFILE_IDENTIFIER });
    bus.publish({ type: "focus.profile.decision", action: "remove", reason, owners: currentOwners() });

    // Cập nhật trạng thái Focus cho LAPS Agent (để gỡ chặn trên macOS trong /etc/hosts)
    if (lapsService) {
      lapsService.setFocusState(false, []);
    }
  };

  /**
   * Focus (manual, duration, HOẶC recurring schedule đang trong khung giờ)
   * đang thực sự có profile Focus (FOCUS_PROFILE_IDENTIFIER) trên máy.
   *
   * Safe Mode ĐÃ TÁCH RIÊNG (dùng SAFE_PROFILE_IDENTIFIER + danh sách app
   * sensitive_apps.json độc lập) nên không còn liên quan tới việc profile
   * Focus có cần đẩy lại hay không - bỏ `safeModeService.isActive()` khỏi
   * điều kiện này.
   *
   * BUG ĐÃ SỬA (trước đây thiếu isWithinScheduleWindowToday()): khi Focus
   * đang BẬT do recurring schedule (không phải manual/duration), hàm luôn
   * trả về false. Hậu quả: /focus blockadd|blockremove tưởng Focus đang TẮT
   * nên chỉ lưu vào file mà KHÔNG đẩy xuống máy ngay, dù app trên thực tế
   * đang bị Focus schedule chặn - state trên bot và trên máy bị lệch nhau
   * cho tới tận lần recurring trigger tiếp theo (hôm sau).
   *
   * Giờ tính CẢ Sleep Mode khi nó chưa được override cho phiên hiện tại.
   */
  const isFocusActiveNow = (): boolean => {
    // Sleep break cuối tuần là override tạm thời cho toàn bộ profile Focus,
    // kể cả khi đang chồng manual/duration/recurring owner.
    if (scheduler.getSleepUnlockStatus().breakActive) return false;
    return (
      manuallyActive ||
      scheduler.activeDurationSchedule() !== null ||
      (scheduler.isWithinScheduleWindowToday() && !scheduler.isOnBreak()) ||
      scheduler.isWithinSleepWindow()
    );
  };

  const requireNotWithinSchedule = (actionLabel: string): void => {
    if (scheduler.isWithinSleepWindow()) {
      throw new ValidationError(
        `Đang trong Sleep Mode (${FocusScheduler.SLEEP_START} - ${FocusScheduler.SLEEP_END}) nên /focus ${actionLabel} không có tác dụng. ` +
          `Có thể mở khóa /focus off bằng cách AC 3 task Codeforces hợp lệ từ lúc Sleep bắt đầu rồi dùng /refresh.`
      );
    }
    if (scheduler.isWithinScheduleWindowToday()) {
      throw new ValidationError(
        `Đang trong khung giờ 1 schedule active nên /focus ${actionLabel} không có tác dụng. ` +
          `Dùng /focus break <time> để tạm ngưng (mặc định 15 phút), hoặc /focus schedule skip để bỏ qua schedule hôm nay.`
      );
    }
  };

  const serviceApi: FocusServiceApi = {
    async enable(durationMs?: number): Promise<void> {
      if (safeModeService.isActive()) {
        throw new ValidationError(
          "Safe mode đang bật - dùng /safe off trước khi bật Focus."
        );
      }
      requireNotWithinSchedule("on");
      // BUG CŨ: enable() tạo schedule mới mà không dọn state cũ, nên gọi
      // /focus <duration> nhiều lần (hoặc /focus on sau khi đã có 1 duration
      // đang chạy) tạo ra NHIỀU duration-schedule cùng tồn tại - status()/
      // extend()/cancel() chỉ thao tác trên 1 cái (cái cũ nhất, do dùng
      // .find()), còn (các) cái kia vẫn tự hết hạn ngầm sau đó và tắt Focus
      // ngoài ý muốn dù người dùng tưởng đã set lại hoặc đã chuyển sang bật
      // vô thời hạn. Luôn dọn sạch state cũ trước khi set state mới để chỉ
      // có duy nhất 1 "nguồn sự thật" tại 1 thời điểm.
      scheduler.cancelAllDurations();
      manuallyActive = false;
      await installFocusProfile(
        durationMs ? "duration-enable" : "manual-enable",
        durationMs ? "duration" : "manual"
      );
      if (durationMs) {
        scheduler.scheduleDuration(durationMs);
      } else {
        manuallyActive = true;
      }
      bus.publish({ type: "focus.enabled", durationMs });
    },

    async disable(unlockedForToday = false): Promise<FocusDisableResult> {
      if (safeModeService.isActive()) {
        throw new ValidationError(
          "Safe mode đang bật - dùng /safe off để tắt Focus."
        );
      }
      if (scheduler.isWithinSleepTimeRange()) {
        const unlock = scheduler.getSleepUnlockStatus();
        if (unlock.disabled && !unlockedForToday) {
          const focusStillActive =
            scheduler.isWithinScheduleWindowToday() && !scheduler.isOnBreak();
          return { sleepModeDisabled: true, focusStillActive };
        }
        if (!unlockedForToday && !unlock.eligible) {
          throw new ValidationError(
            "Đang trong Sleep Mode. Cần AC ít nhất 3 task Codeforces hợp lệ từ lúc Sleep bắt đầu rồi dùng /refresh trước khi tắt."
          );
        }
        scheduler.disableSleepForCurrentSession(new Date(), unlockedForToday);
        scheduler.recordFocusOff();
        scheduler.cancelAllDurations();
        manuallyActive = false;
        if (unlockedForToday) {
          while (scheduler.scheduleWindowToday()) {
            scheduler.skipToday(scheduler.scheduleWindowToday()!.id);
          }
          scheduler.clearBreak();
        }
        const focusStillActive = scheduler.isWithinScheduleWindowToday() && !scheduler.isOnBreak();
        if (!focusStillActive) await removeFocusProfile("sleep-override");
        bus.publish({ type: "focus.sleep.overridden" });
        return { sleepModeDisabled: true, focusStillActive };
      }
      if (unlockedForToday) {
        while (scheduler.scheduleWindowToday()) {
          scheduler.skipToday(scheduler.scheduleWindowToday()!.id);
        }
        scheduler.clearBreak();
      } else {
        requireNotWithinSchedule("off");
      }
      // Dọn TOÀN BỘ duration-schedule (không chỉ 1 cái tìm được bởi
      // activeDurationSchedule()) để tránh còn sót schedule "ma" tự hết hạn
      // sau này và bắn thông báo "focus.disabled" giả dù người dùng đã tắt
      // Focus thủ công từ trước.
      scheduler.cancelAllDurations();
      manuallyActive = false;
      await removeFocusProfile("manual-disable");
      scheduler.recordFocusOff();
      bus.publish({ type: "focus.disabled" });
      return { sleepModeDisabled: false, focusStillActive: false };
    },

    status(): FocusStatus {
      const active = scheduler.activeDurationSchedule();
      const withinSchedule = scheduler.isWithinScheduleWindowToday();
      const withinSleep = scheduler.isWithinSleepWindow();
      const onBreak = scheduler.isOnBreak();
      const breakRemainingMs = scheduler.breakRemainingMs();
      const sleepUnlock = scheduler.getSleepUnlockStatus();
      const lostFocus = scheduler.getLostFocusStatus();
      if (active) {
        return {
          active: !sleepUnlock.breakActive,
          remainingMs: scheduler.remainingMs(active.id),
          withinSchedule,
          withinSleep,
          onBreak,
          breakRemainingMs,
          sleepUnlock,
          lostFocus,
        };
      }
      return {
        active: isFocusActiveNow(),
        remainingMs: null,
        withinSchedule,
        withinSleep,
        onBreak,
        breakRemainingMs,
        sleepUnlock,
        lostFocus,
      };
    },

    async extend(ms: number): Promise<void> {
      const active = scheduler.activeDurationSchedule();
      if (!active) {
        throw new ValidationError("Không có Focus session (duration-based) nào đang chạy để extend.");
      }
      scheduler.extendDuration(active.id, ms);
    },

    async cancel(): Promise<void> {
      requireNotWithinSchedule("cancel");
      scheduler.cancelAllDurations();
      manuallyActive = false;
      await removeFocusProfile("cancel");
      bus.publish({ type: "focus.disabled" });
    },

    async breakFocus(ms: number): Promise<void> {
      const lostStatus = scheduler.getLostFocusStatus();
      if (lostStatus.active) {
        throw new ValidationError(
          `🔒 Focus Lost Mode đang chạy (còn ${formatDuration(lostStatus.remainingMs ?? 0)}). Chế độ này không có break, chỉ mở khóa khi đã xong session.`
        );
      }
      if (scheduler.isWithinSleepTimeRange()) {
        const sleep = scheduler.getSleepUnlockStatus();
        if (sleep.disabled) {
          throw new ValidationError("Sleep Mode đã được tắt cho phiên hiện tại.");
        }
        if (sleep.breakUsed) {
          if (sleep.breakActive) {
            throw new ValidationError(
              `Phiên Sleep break 1 giờ đang chạy (còn ${formatDuration(sleep.breakRemainingMs)}). ` +
                `Nếu profile chưa được gỡ hoặc gặp lỗi, dùng /focus redo (hoặc /redo) để làm mới trạng thái và gỡ lại profile (giữ nguyên thời gian cũ).`
            );
          }
          throw new ValidationError(
            "Đã dùng lượt Sleep break 1 giờ duy nhất của phiên này."
          );
        }
        if (ms !== FocusScheduler.WEEKEND_SLEEP_BREAK_MS) {
          throw new ValidationError("Sleep break chỉ có thời lượng cố định 1 giờ.");
        }
        if (!scheduler.startWeekendSleepBreak()) {
          throw new ValidationError("Không thể bắt đầu Sleep break cho phiên hiện tại.");
        }
        if (!isFocusActiveNow()) await removeFocusProfile("weekend-sleep-break-start");
        bus.publish({
          type: "focus.sleep.break.started",
          durationMs: FocusScheduler.WEEKEND_SLEEP_BREAK_MS,
        });
        return;
      }
      if (!scheduler.isWithinScheduleWindowToday()) {
        throw new ValidationError(
          "Không có schedule nào đang active để break. /focus break chỉ dùng được khi đang trong khung giờ 1 schedule."
        );
      }

      const usage = scheduler.getBreakUsageToday();
      if (usage.count >= FocusScheduler.MAX_BREAKS_PER_DAY) {
        throw new ValidationError(
          `Đã dùng hết ${FocusScheduler.MAX_BREAKS_PER_DAY} lần /focus break trong hôm nay. Thử lại vào ngày mai.`
        );
      }
      const remainingMs = FocusScheduler.MAX_BREAK_TOTAL_MS_PER_DAY - usage.totalMs;
      if (remainingMs <= 0) {
        throw new ValidationError(
          `Đã dùng hết tổng ${formatDuration(FocusScheduler.MAX_BREAK_TOTAL_MS_PER_DAY)} break trong hôm nay. Thử lại vào ngày mai.`
        );
      }
      if (ms > remainingMs) {
        throw new ValidationError(
          `Chỉ còn ${formatDuration(remainingMs)} thời gian break trong hôm nay (đã yêu cầu ${formatDuration(ms)}). ` +
            `Dùng /focus break ${Math.max(1, Math.floor(remainingMs / 60000))}m hoặc ít hơn.`
        );
      }

      scheduler.startBreak(ms);
      if (!isFocusActiveNow()) await removeFocusProfile("break-start");
      const usageAfter = scheduler.getBreakUsageToday();
      bus.publish({
        type: "focus.break.started",
        durationMs: ms,
        breaksRemainingToday: FocusScheduler.MAX_BREAKS_PER_DAY - usageAfter.count,
        breakMsRemainingToday: FocusScheduler.MAX_BREAK_TOTAL_MS_PER_DAY - usageAfter.totalMs,
      });
    },

    async redoBreak(): Promise<{
      breakType: "sleep" | "regular" | "schedule-skip";
      remainingMs: number;
      breakUntil?: string;
      scheduleId?: string;
    }> {
      const currentStatus = serviceApi.status();
      const inSleepBreak =
        currentStatus.sleepUnlock.breakActive && currentStatus.sleepUnlock.breakRemainingMs > 0;
      const inRegularBreak = currentStatus.onBreak && (currentStatus.breakRemainingMs ?? 0) > 0;
      const skippedSchedule = scheduler.skippedScheduleToday();

      if (inSleepBreak) {
        // Redo gỡ profile trong phiên sleep break, giữ nguyên breakUntil cũ
        await removeFocusProfile("sleep-break-redo");
        bus.publish({
          type: "focus.sleep.break.started",
          durationMs: currentStatus.sleepUnlock.breakRemainingMs,
        });
        return {
          breakType: "sleep",
          remainingMs: currentStatus.sleepUnlock.breakRemainingMs,
          breakUntil: currentStatus.sleepUnlock.breakUntil,
        };
      }

      if (inRegularBreak) {
        // Regular break
        await removeFocusProfile("break-redo");
        return {
          breakType: "regular",
          remainingMs: currentStatus.breakRemainingMs ?? 0,
        };
      }

      if (skippedSchedule) {
        if (isFocusActiveNow()) {
          throw new ValidationError(
            "Schedule hôm nay đã được skip, nhưng Focus vẫn đang bật vì lý do khác (Sleep Mode / manual / duration / schedule khác) nên không thể gỡ profile."
          );
        }
        await removeFocusProfile("schedule-skip-redo");
        return {
          breakType: "schedule-skip",
          remainingMs: 0,
          scheduleId: skippedSchedule.id,
        };
      }

      throw new ValidationError(
        "Hiện không có phiên Sleep break, break hoặc schedule skip nào đang chạy để refresh/redo."
      );
    },

    breakUsageRemainingToday(): { breaksRemaining: number; totalMsRemaining: number } {
      const usage = scheduler.getBreakUsageToday();
      return {
        breaksRemaining: Math.max(0, FocusScheduler.MAX_BREAKS_PER_DAY - usage.count),
        totalMsRemaining: Math.max(0, FocusScheduler.MAX_BREAK_TOTAL_MS_PER_DAY - usage.totalMs),
      };
    },

    recordSleepAcceptedTasks(acceptedAtValues: readonly string[]): SleepUnlockStatus {
      return scheduler.recordSleepAcceptedTasks(acceptedAtValues);
    },

    async skipToday(scheduleId?: string, now = new Date()): Promise<FocusSchedule> {
      const dow = now.getDay(); // 0 = Chủ nhật, 6 = Thứ bảy
      if (dow !== 0 && dow !== 6) {
        throw new ValidationError(
          "/focus schedule skip chỉ dùng được vào Thứ 7/Chủ Nhật - không dùng được các ngày trong tuần (Thứ 2 - Thứ 6)."
        );
      }

      const wasActive = scheduler.isWithinScheduleWindowToday(now);
      const skipped = scheduler.skipToday(scheduleId, now);
      if (!skipped) {
        throw new ValidationError(
          "Không tìm thấy schedule nào khớp hôm nay để skip. Dùng /focus schedule list để xem danh sách."
        );
      }
      if (wasActive) {
        scheduler.clearBreak();
        if (!isFocusActiveNow()) {
          await removeFocusProfile("schedule-skip");
          bus.publish({ type: "focus.disabled" });
        }
      }
      bus.publish({ type: "focus.schedule.skipped", scheduleId: skipped.id });
      return skipped;
    },

    listSchedules(): FocusSchedule[] {
      return scheduler.listSchedules();
    },

    addRecurringSchedule(daysOfWeek: number[], startTime: string, endTime: string): FocusSchedule {
      return scheduler.addRecurring(daysOfWeek, startTime, endTime);
    },

    enableRecurring(scheduleId: string): void {
      scheduler.enableRecurring(scheduleId);
    },

    disableRecurring(scheduleId: string): void {
      scheduler.disableRecurring(scheduleId);
    },

    async addBlockApplication(bundleId: string): Promise<boolean> {
      addFocusBundleId(restrictedAppsFilePath, bundleId);
      // BUG CŨ: luôn gọi installFocusProfile() vô điều kiện, kể cả khi Focus
      // đang TẮT -> vô tình BẬT profile chặn app trên máy dù bot vẫn báo
      // /focus status là "TẮT" (state trên bot và trên máy lệch nhau), đồng
      // thời bỏ qua luôn kiểm tra Safe Mode. Giờ chỉ đẩy xuống máy NGAY khi
      // Focus (manual/duration) hoặc Safe Mode đang thực sự bật; nếu không,
      // chỉ lưu vào file để áp dụng ở lần bật Focus kế tiếp.
      const appliedNow = isFocusActiveNow();
      if (appliedNow) {
        await installFocusProfile("blocked-app-update");
      }
      return appliedNow;
    },
    async removeBlockApplication(bundleId: string): Promise<boolean> {
      removeFocusBundleId(restrictedAppsFilePath, bundleId);
      const appliedNow = isFocusActiveNow();
      if (appliedNow) {
        await installFocusProfile("blocked-app-update");
      }
      return appliedNow;
    },
    async listBlockApplications(): Promise<string[]> {
      return loadFocusBundleIds(restrictedAppsFilePath);
    },

    async addBlockWebsite(url: string): Promise<boolean> {
      addFocusWebsite(focusWebsitesFilePath, url);
      const appliedNow = isFocusActiveNow();
      if (appliedNow) {
        await installFocusProfile("blocked-website-update");
      }
      return appliedNow;
    },
    async removeBlockWebsite(url: string): Promise<boolean> {
      removeFocusWebsite(focusWebsitesFilePath, url);
      const appliedNow = isFocusActiveNow();
      if (appliedNow) {
        await installFocusProfile("blocked-website-update");
      }
      return appliedNow;
    },
    async listBlockWebsites(): Promise<string[]> {
      return loadFocusWebsites(focusWebsitesFilePath);
    },

    debugOwnership(): FocusOwnershipDebug {
      const duration = scheduler.activeDurationSchedule() !== null;
      const recurring = scheduler.isWithinScheduleWindowToday() && !scheduler.isOnBreak();
      const sleep = scheduler.isWithinSleepWindow();
      return {
        manual: manuallyActive,
        duration,
        recurring,
        sleep,
        breakActive: scheduler.isOnBreak(),
        safeMode: safeModeService.isActive(),
        profileRequired: manuallyActive || duration || recurring || sleep,
      };
    },

    // --- Nội bộ, dùng bởi main.ts wiring FocusScheduler ---
    async scheduleActivate(): Promise<void> {
      await installFocusProfile("schedule-start");
      bus.publish({ type: "focus.enabled" });
    },
    async scheduleDeactivate(): Promise<void> {
      // Recurring/duration source vừa hết không đồng nghĩa profile được phép
      // gỡ: Sleep Mode hoặc một source Focus khác có thể vẫn đang giữ nó.
      if (!isFocusActiveNow()) {
        await removeFocusProfile("schedule-end");
        bus.publish({ type: "focus.disabled" });
      }
    },
    async sleepActivate(): Promise<void> {
      await installFocusProfile("sleep-start");
      bus.publish({ type: "focus.sleep.enabled" });
    },
    async sleepDeactivate(): Promise<void> {
      if (!isFocusActiveNow()) await removeFocusProfile("sleep-end");
      bus.publish({ type: "focus.sleep.disabled" });
    },
    isFocusActiveNow,

    async enableLostFocus(durationMs: number): Promise<{ endAt: string; deviceNames: string[] }> {
      if (!Number.isFinite(durationMs) || durationMs <= 0) {
        throw new ValidationError("Thời lượng Focus Lost Mode phải lớn hơn 0.");
      }
      const existing = scheduler.getLostFocusStatus();
      if (existing.active) {
        throw new ValidationError(
          `🔒 Focus Lost Mode đang chạy (còn ${formatDuration(existing.remainingMs ?? 0)}). Chỉ mở khóa khi đã xong session.`
        );
      }

      const lapsSerial = lapsService?.getStatus().serialNumber;
      const allDevices = deviceManager ? deviceManager.listDevices() : [];
      const candidateDevices =
        allDevices.length > 0
          ? allDevices
          : [{ udid: deviceCommands.deviceUUID || "default", name: "Default" }];
      const phoneDevices = candidateDevices.filter(
        (dev) => !isMacDevice(dev, lapsSerial, macDeviceUUID)
      );
      if (phoneDevices.length === 0) {
        throw new ValidationError("Không tìm thấy thiết bị điện thoại nào để bật Lost Mode.");
      }

      const endAt = new Date(Date.now() + durationMs);
      const endTimeText = endAt.toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
      });
      const lockMessage = `Focus Mode: Đang khóa đến ${endTimeText} (không có break).`;

      const lockedUdids: string[] = [];
      const lockedNames: string[] = [];
      let lastError: Error | null = null;

      for (const dev of phoneDevices) {
        const cmd = getDeviceCmd(dev.udid);
        if (typeof cmd.enableLostMode !== "function") continue;
        try {
          getLogger().info("[focusService] Đang đưa điện thoại vào Lost Mode (Focus)", {
            udid: dev.udid,
            name: dev.name,
            durationMs,
          });
          await cmd.enableLostMode("", lockMessage);
          lockedUdids.push(dev.udid);
          lockedNames.push(dev.name || dev.udid);
        } catch (err) {
          lastError = err as Error;
          getLogger().warn("[focusService] Không thể bật Lost Mode trên điện thoại", {
            udid: dev.udid,
            name: dev.name,
            error: (err as Error).message,
          });
        }
      }

      if (lockedUdids.length === 0) {
        throw lastError ?? new ValidationError("Không thể gửi lệnh Lost Mode xuống điện thoại nào.");
      }

      const session = scheduler.startLostFocus(durationMs, lockedUdids);
      bus.publish({
        type: "focus.lost.enabled",
        durationMs,
        endAt: session.endAt,
        deviceCount: lockedUdids.length,
      });

      return { endAt: session.endAt, deviceNames: lockedNames };
    },

    async lostFocusDeactivate(deviceUdids: string[]): Promise<void> {
      const uniqueUdids = [...new Set(deviceUdids.filter(Boolean))];
      for (const udid of uniqueUdids) {
        const cmd = getDeviceCmd(udid);
        if (typeof cmd.disableLostMode !== "function") continue;
        try {
          getLogger().info("[focusService] Hết phiên Focus Lost Mode - đang mở khóa điện thoại", {
            udid,
          });
          await cmd.disableLostMode();
        } catch (err) {
          getLogger().error("[focusService] Không thể tắt Lost Mode khi hết phiên Focus", {
            udid,
            error: (err as Error).message,
          });
          bus.publish({
            type: "error",
            source: "focusService.lostFocusDeactivate",
            message: `Không thể mở khóa Lost Mode cho ${udid}: ${(err as Error).message}`,
          });
        }
      }
      bus.publish({
        type: "focus.lost.disabled",
        deviceCount: uniqueUdids.length,
      });
    },
  };

  // Khởi tạo focusState ban đầu cho LAPS Agent nếu có
  if (lapsService) {
    const active = isFocusActiveNow();
    const websites = active ? loadFocusWebsites(focusWebsitesFilePath) : [];
    lapsService.setFocusState(active, websites);
  }

  return serviceApi;
}
