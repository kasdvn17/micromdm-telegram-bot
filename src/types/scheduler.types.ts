export type FocusScheduleType = "duration" | "recurring";

export interface FocusSchedule {
  id: string;
  type: FocusScheduleType;
  createdAt: string;
  /** Chỉ có khi type = "duration" */
  endAt?: string;
  /** Chỉ có khi type = "recurring" */
  recurring?: {
    daysOfWeek: number[]; // 0 = Chủ nhật ... 6 = Thứ bảy
    startTime: string; // "HH:mm", giờ local server
    endTime: string; // "HH:mm"
    /** "YYYY-MM-DD" - nếu trùng ngày hôm nay thì bỏ qua occurrence của ngày đó
     *  (đặt bởi /focus schedule skip). Tự hết hiệu lực khi sang ngày khác. */
    skippedDate?: string;
  };
  enabled: boolean;
}

export interface LostFocusSession {
  startedAt: string;
  endAt: string;
  deviceUdids: string[];
}

export interface SchedulerState {
  schedules: FocusSchedule[];
  /** Phiên Focus Lost Mode (chỉ điện thoại, không break, chỉ mở khóa khi hết session). */
  lostFocus?: LostFocusSession;
  /** Lần /focus off gần nhất theo ngày local. Sleep Mode của cùng ngày này
   *  được phép tắt lại mà không phải hoàn thành thêm 3 task sau 22:00. */
  lastFocusOff?: {
    date: string;
    disabledAt: string;
  };
  /** ISO timestamp - trong lúc breakUntil > now, Focus bị tạm ngưng dù đang
   *  trong khung giờ recurring active (đặt bởi /focus break <time>). Tự hết
   *  hiệu lực khi qua mốc thời gian này - scheduler tick sẽ tự bật lại Focus
   *  nếu vẫn còn đang trong khung giờ recurring. */
  breakUntil?: string;
  /** Số lần + tổng thời gian đã dùng /focus break TRONG NGÀY "date"
   *  ("YYYY-MM-DD"). Tự reset khi sang ngày khác (so sánh date !== hôm nay). */
  breakUsage?: {
    date: string;
    count: number;
    totalMs: number;
  };
  /** Tiến độ mở khóa Sleep Mode của phiên bắt đầu lúc 22:00 ngày sessionDate. */
  sleepUnlock?: {
    sessionDate: string;
    acceptedTaskCount: number;
    qualifiedAt?: string;
    disabledAt?: string;
    /** Sleep break cuối tuần: tối đa đúng một lần trong toàn bộ phiên 22:00-05:00. */
    breakUsedAt?: string;
    breakUntil?: string;
  };
}

export interface SleepUnlockStatus {
  withinTimeRange: boolean;
  sessionDate?: string;
  sessionStartedAt?: string;
  breakUntil?: string;
  acceptedTaskCount: number;
  requiredTaskCount: number;
  eligible: boolean;
  unlockedByEarlierFocusOff: boolean;
  disabled: boolean;
  weekendSession: boolean;
  breakUsed: boolean;
  breakActive: boolean;
  breakRemainingMs: number;
}

export interface MarkLostState {
  active: boolean;
  startedAt?: string;
}
