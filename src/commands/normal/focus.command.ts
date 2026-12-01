import { AuthTier, CommandContext, CommandDefinition } from "../../types/command.types";
import { FocusServiceApi } from "../../services/focusService";
import { FocusScheduler } from "../../scheduler/focusScheduler";
import { parseDurationToMs, formatDuration, normalizeTimeOfDay, parseDaysOfWeek } from "../../utils/time";
import { ValidationError } from "../../utils/errors";
import { CodeforcesTaskServiceApi } from "../../services/codeforcesTaskService";

const DAY_NAMES = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

function focusOffGateOptions(status: ReturnType<FocusServiceApi["status"]>) {
  return status.sleepUnlock.withinTimeRange && status.sleepUnlock.sessionStartedAt
    ? { since: status.sleepUnlock.sessionStartedAt, requiredCount: 3 }
    : { requiredCount: 7 };
}

export function createFocusCommand(
  focusService: FocusServiceApi,
  codeforcesTasks?: Pick<
    CodeforcesTaskServiceApi,
    | "assertBreakAllowed"
    | "recordBreakStarted"
    | "assertFocusOffAllowed"
    | "getDailyGateStatus"
  >
): CommandDefinition {
  return {
    name: "focus",
    tier: AuthTier.Normal,
    handler: async (ctx: CommandContext): Promise<string> => {
      const [sub, ...rest] = ctx.effectiveArgs;

      switch (sub) {
        case "on":
          await focusService.enable();
          return "🎯 Focus mode đã BẬT (vô thời hạn cho tới khi /focus off).";

        case "off":
          {
            const status = focusService.status();
            const inSleepMode =
              status.sleepUnlock.withinTimeRange &&
              !status.sleepUnlock.disabled;

            // Nếu người dùng chỉ định duration (vd: /focus off 1h), trong phiên Sleep
            // sẽ kích hoạt lượt tắt Focus 1 giờ (Sleep break).
            const durationArg = rest[0];
            if (inSleepMode && durationArg) {
              const ms = parseDurationToMs("60m");
              await focusService.breakFocus(ms);
              return "🌙 Đã bắt đầu tắt Focus 1 giờ (Sleep break). Đây là lượt duy nhất của phiên Sleep này.";
            }

            // Backward compatibility: các bản cũ chưa ghi lastFocusOff vào JSON.
            // Nếu đang ở Sleep Mode và gate 7 task của cả ngày đã đạt, đây là
            // bằng chứng đủ để tái sử dụng quyền mở khóa của lần Focus off cũ.
            const legacyDailyUnlock = !!(
              status.sleepUnlock.withinTimeRange &&
              codeforcesTasks?.getDailyGateStatus(
                ctx.message.telegramId,
                { requiredCount: 7 }
              ).focusOffAllowed
            );
            const sleepBypass =
              status.sleepUnlock.withinTimeRange &&
              (status.sleepUnlock.unlockedByEarlierFocusOff || legacyDailyUnlock);
            if (!sleepBypass) {
              if (inSleepMode && !status.sleepUnlock.breakUsed && !status.sleepUnlock.breakActive) {
                let gatePassed = false;
                if (codeforcesTasks) {
                  try {
                    codeforcesTasks.assertFocusOffAllowed(
                      ctx.message.telegramId,
                      focusOffGateOptions(status)
                    );
                    gatePassed = true;
                  } catch {
                    gatePassed = false;
                  }
                }
                if (!gatePassed) {
                  await focusService.breakFocus(FocusScheduler.WEEKEND_SLEEP_BREAK_MS);
                  return "🌙 Đã bắt đầu tắt Focus 1 giờ (Sleep break). Đây là lượt duy nhất của phiên Sleep này.";
                }
              } else {
                codeforcesTasks?.assertFocusOffAllowed(
                  ctx.message.telegramId,
                  focusOffGateOptions(status)
                );
              }
            }
            const result = await focusService.disable(!!codeforcesTasks || sleepBypass);
            if (result.sleepModeDisabled) {
              return result.focusStillActive
                ? "🌙 Sleep Mode đã tắt cho phiên hôm nay, nhưng Focus vẫn bật do recurring schedule đang active."
                : "🌙 Sleep Mode đã tắt cho phần còn lại của phiên hôm nay.";
            }
            return "🎯 Focus mode đã TẮT.";
          }

        case "status": {
          const status = focusService.status();
          const remaining = focusService.breakUsageRemainingToday();
          const legacyDailyUnlock = !!(
            status.sleepUnlock.withinTimeRange &&
            codeforcesTasks?.getDailyGateStatus(
              ctx.message.telegramId,
              { requiredCount: 7 }
            ).focusOffAllowed
          );
          const gate = codeforcesTasks?.getDailyGateStatus(
            ctx.message.telegramId,
            focusOffGateOptions(status)
          );
          const codeforcesInfo = gate
            ? `\nCodeforces tasks: ${gate.acceptedSinceLastBreak}/${gate.breakRequiredCount} task mới cho break; ${gate.focusOffAcceptedCount}/${gate.focusOffRequiredCount} task cho /focus off.`
            : "";
          const lostInfo = status.lostFocus?.active
            ? `\n🔒 Focus Lost Mode (chỉ điện thoại, không break): đang BẬT - còn ${formatDuration(status.lostFocus.remainingMs ?? 0)} (${status.lostFocus.deviceUdids.length} thiết bị).`
            : "";
          const breakInfo = `\nBreak còn lại hôm nay: ${remaining.breaksRemaining} lần / ${formatDuration(remaining.totalMsRemaining)}.${codeforcesInfo}${lostInfo}`;
          if (status.sleepUnlock.withinTimeRange && status.sleepUnlock.disabled) {
            return `🌙 Sleep Mode đã được TẮT cho phiên hôm nay.${breakInfo}`;
          }
          if (status.sleepUnlock.breakActive) {
            return `🌙 Sleep break đang chạy - còn ${formatDuration(status.sleepUnlock.breakRemainingMs)}. Lượt duy nhất của phiên này đã được dùng (dùng /focus redo hoặc /redo nếu cần gỡ lại profile).${breakInfo}`;
          }
          if (status.withinSleep) {
            return status.sleepUnlock.unlockedByEarlierFocusOff || legacyDailyUnlock
              ? `😴 Đang trong Sleep Mode (22:00 - 05:00). /focus off đã được mở khóa vì hôm nay bạn từng tắt Focus thành công.${breakInfo}`
              : `😴 Đang trong Sleep Mode (22:00 - 05:00). Cần đủ 3 task AC từ lúc Sleep bắt đầu và /refresh để dùng /focus off.${breakInfo}`;
          }
          if (status.onBreak) {
            return `🎯 Focus đang TẠM NGƯNG (break) - còn ${formatDuration(status.breakRemainingMs ?? 0)}, sẽ tự bật lại nếu vẫn trong khung giờ schedule.${breakInfo}`;
          }
          const scheduleNote = status.withinSchedule ? " (theo schedule)" : "";
          return (
            (status.active
              ? `🎯 Focus đang BẬT${scheduleNote}${status.remainingMs ? ` - còn ${formatDuration(status.remainingMs)}` : ""}`
              : "🎯 Focus đang TẮT.") + breakInfo
          );
        }

        case "debug": {
          const ownership = focusService.debugOwnership();
          return [
            "🧭 Focus ownership",
            `${ownership.manual ? "✅" : "❌"} Manual`,
            `${ownership.duration ? "✅" : "❌"} Duration`,
            `${ownership.recurring ? "✅" : "❌"} Recurring schedule`,
            `${ownership.sleep ? "✅" : "❌"} Sleep Mode`,
            `${ownership.breakActive ? "✅" : "❌"} Break active`,
            `${ownership.safeMode ? "✅" : "❌"} Safe Mode (profile riêng)`,
            `Focus profile cần tồn tại: ${ownership.profileRequired ? "CÓ" : "KHÔNG"}`,
          ].join("\n");
        }

        case "break": {
          if (rest.length > 1) {
            throw new ValidationError("Cú pháp: /focus break [duration]");
          }
          const status = focusService.status();
          const inSleep =
            status.sleepUnlock.withinTimeRange &&
            !status.sleepUnlock.disabled;
          if (!inSleep) {
            codeforcesTasks?.assertBreakAllowed(ctx.message.telegramId);
          }
          const durationArg = rest[0] ?? (inSleep ? "1h" : "15m");
          const ms = parseDurationToMs(durationArg);
          await focusService.breakFocus(ms);
          if (!inSleep) {
            codeforcesTasks?.recordBreakStarted(ctx.message.telegramId);
          }
          if (inSleep) {
            return "🌙 Đã bắt đầu Sleep break 1 giờ. Đây là lượt duy nhất của phiên Sleep này.";
          }
          const remaining = focusService.breakUsageRemainingToday();
          return (
            `⏸️ Đã tạm ngưng Focus trong ${formatDuration(ms)}. Sẽ tự bật lại nếu vẫn còn trong khung giờ schedule.\n` +
            `Còn lại hôm nay: ${remaining.breaksRemaining} lần / ${formatDuration(remaining.totalMsRemaining)}.`
          );
        }

        case "remaining": {
          const status = focusService.status();
          if (!status.active || status.remainingMs === null) {
            return "🎯 Không có Focus session giới hạn thời gian nào đang chạy.";
          }
          return `⏱️ Còn lại: ${formatDuration(status.remainingMs)}`;
        }

        case "extend": {
          const durationArg = rest[0];
          if (!durationArg) throw new ValidationError("Cú pháp: /focus extend <duration>, vd: /focus extend 30m");
          await focusService.extend(parseDurationToMs(durationArg));
          return `🎯 Đã gia hạn thêm ${durationArg}.`;
        }

        case "cancel":
          await focusService.cancel();
          return "🎯 Đã huỷ Focus session hiện tại.";

        case "redo":
        case "retry":
        case "refresh": {
          const result = await focusService.redoBreak();
          const timeRemaining = formatDuration(result.remainingMs);
          if (result.breakType === "sleep") {
            const endsAtText = result.breakUntil
              ? ` (kết thúc lúc ${new Date(result.breakUntil).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })})`
              : "";
            return (
              `🔄 Đã refresh trạng thái và redo thao tác gỡ profile Focus thành công.\n` +
              `🌙 Phiên Sleep break 60p vẫn giữ nguyên thời gian cũ: còn lại ${timeRemaining}${endsAtText}.\n` +
              `• Điện thoại: Đã gửi lệnh gỡ profile Focus.\n` +
              `• macOS: Đã unblock website trong /etc/hosts và gỡ profile web filter.`
            );
          }
          return (
            `🔄 Đã refresh trạng thái và redo thao tác gỡ profile Focus thành công.\n` +
            `☕ Thời gian break còn lại: ${timeRemaining}.\n` +
            `• Đã gửi lại lệnh gỡ profile trên cả 2 máy.`
          );
        }

        case "schedule": {
          const scheduleAction = rest[0];
          if (scheduleAction === "list") {
            const schedules = focusService.listSchedules();
            if (schedules.length === 0) return "📋 Chưa có schedule nào.";
            return schedules
              .map((s) => {
                const label = `[${s.id.slice(0, 8)}] ${s.type} - ${s.enabled ? "enabled" : "disabled"}`;
                if (s.type === "recurring" && s.recurring) {
                  const days = s.recurring.daysOfWeek.map((d) => DAY_NAMES[d]).join(",");
                  return `- ${label} - ${s.recurring.startTime}-${s.recurring.endTime} (${days})`;
                }
                return `- ${label}`;
              })
              .join("\n");
          }
          if (scheduleAction === "add") {
            const startTime = normalizeTimeOfDay(rest[1] ?? "");
            const endTime = normalizeTimeOfDay(rest[2] ?? "");
            if (startTime >= endTime) {
              throw new ValidationError(
                `Giờ bắt đầu (${startTime}) phải nhỏ hơn giờ kết thúc (${endTime}). Chưa hỗ trợ khung giờ qua đêm.`
              );
            }
            const daysOfWeek = parseDaysOfWeek(rest[3]);
            const schedule = focusService.addRecurringSchedule(daysOfWeek, startTime, endTime);
            const days = daysOfWeek.map((d) => DAY_NAMES[d]).join(",");
            return `📋 Đã tạo schedule [${schedule.id.slice(0, 8)}]: Focus BẬT ${startTime}-${endTime} (${days}).`;
          }
          if (scheduleAction === "enable" || scheduleAction === "disable") {
            const scheduleId = rest[1];
            if (!scheduleId) throw new ValidationError("Cú pháp: /focus schedule enable|disable <scheduleId>");
            if (scheduleAction === "enable") focusService.enableRecurring(scheduleId);
            else focusService.disableRecurring(scheduleId);
            return `📋 Schedule ${scheduleId} đã ${scheduleAction === "enable" ? "bật" : "tắt"}.`;
          }
          if (scheduleAction === "skip") {
            const scheduleId = rest[1]; // optional - không truyền thì tự tìm schedule của hôm nay
            const skipped = await focusService.skipToday(scheduleId);
            return `⏭️ Đã bỏ qua schedule [${skipped.id.slice(0, 8)}] cho HÔM NAY. Sẽ tự hoạt động lại bình thường từ ngày mai.`;
          }
          throw new ValidationError(
            "Cú pháp: /focus schedule list|add <start> <end> [days]|enable <id>|disable <id>|skip [id]\n" +
              'Vd: /focus schedule add 06:00 23:00 (mặc định tất cả các ngày, hoặc truyền "1,2,3,4,5" cho T2-T6, 0=CN)'
          );
        }

        case "blockadd": {
          const bundleId = rest[0];
          if (!bundleId) throw new ValidationError("Cú pháp: /focus blockadd <bundleId>");
          const appliedNow = await focusService.addBlockApplication(bundleId);
          return appliedNow
            ? `🚫 Đã thêm "${bundleId}" vào danh sách chặn và áp dụng NGAY (Focus/Safe Mode đang bật).`
            : `🚫 Đã thêm "${bundleId}" vào danh sách chặn. Sẽ áp dụng khi bật Focus lần tới (hiện Focus đang TẮT nên chưa đẩy xuống máy).`;
        }

        case "blockremove": {
          throw new ValidationError("Lệnh /focus blockremove đã bị vô hiệu hóa.");
        }

        case "blocklist": {
          const blockList = await focusService.listBlockApplications();
          return blockList.length === 0
            ? "📋 Danh sách chặn ứng dụng trong Focus mode đang trống."
            : blockList.map((b) => `- ${b}`).join("\n");
        }

        case "blwadd": {
          const url = rest[0];
          if (!url) throw new ValidationError("Cú pháp: /focus blwadd <website>");
          const appliedNow = await focusService.addBlockWebsite(url);
          return appliedNow
            ? `🚫 Đã thêm website "${url}" vào danh sách chặn và áp dụng NGAY (Focus đang bật).`
            : `🚫 Đã thêm website "${url}" vào danh sách chặn. Sẽ áp dụng khi bật Focus lần tới (hiện Focus đang TẮT nên chưa đẩy xuống máy).`;
        }

        case "blwremove": {
          throw new ValidationError("Lệnh /focus blwremove đã bị vô hiệu hóa.");
        }

        case "blwlist": {
          const websites = await focusService.listBlockWebsites();
          return websites.length === 0
            ? "📋 Danh sách chặn website trong Focus mode đang trống."
            : websites.map((w) => `- ${w}`).join("\n");
        }

        case "lost": {
          const arg = rest[0];
          if (!arg) {
            throw new ValidationError("Cú pháp: /focus lost <duration|status>, vd: /focus lost 30m");
          }
          if (arg === "status") {
            const lost = focusService.status().lostFocus;
            if (!lost?.active) {
              return "🔓 Focus Lost Mode đang TẮT.";
            }
            const endsAtText = lost.endAt
              ? ` (mở khóa lúc ${new Date(lost.endAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })})`
              : "";
            return `🔒 Focus Lost Mode đang BẬT trên ${lost.deviceUdids.length} điện thoại - còn ${formatDuration(lost.remainingMs ?? 0)}${endsAtText}. Không có break.`;
          }
          if (arg === "off" || arg === "cancel" || arg === "break") {
            throw new ValidationError(
              "🔒 Focus Lost Mode không có break và không thể tắt sớm — chỉ tự mở khóa khi đã xong session."
            );
          }
          const ms = parseDurationToMs(arg);
          const { endAt, deviceNames } = await focusService.enableLostFocus(ms);
          const endsAtText = new Date(endAt).toLocaleTimeString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
          });
          return (
            `🔒 Focus Lost Mode đã BẬT trong ${formatDuration(ms)} (mở khóa lúc ${endsAtText}).\n` +
            `📱 Điện thoại: ${deviceNames.join(", ")}\n` +
            `⛔ Không có break — chỉ tự mở khóa khi hết session.`
          );
        }

        default: {
          // không match subcommand nào -> thử parse như duration, vd "/focus 90m"
          if (!sub) throw new ValidationError("Cú pháp: /focus on|off|status|lost <d>|redo|remaining|extend <d>|cancel|break [d]|schedule|blockadd|blocklist|blwadd|blwlist ...");
          const ms = parseDurationToMs(sub);
          await focusService.enable(ms);
          return `🎯 Focus mode đã BẬT trong ${formatDuration(ms)}.`;
        }
      }
    },
  };
}
