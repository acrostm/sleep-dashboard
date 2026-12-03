import { habitualSleepWindow } from "./metrics.js";
import { formatClockMinutes, isMinuteInWindow, minutesOfDayInTimeZone } from "./time.js";

function hoursBetween(later, earlier) {
  return (later.getTime() - earlier.getTime()) / 3600000;
}

function freshnessLabel(sync, now) {
  const latest = sync?.sourceLatestAt || sync?.dataLatestAt || sync?.finishedAt;
  if (!latest) return "尚无同步记录";
  const minutes = Math.max(0, Math.round((now.getTime() / 1000 - latest) / 60));
  if (minutes < 60) return `数据约 ${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `数据约 ${hours} 小时 ${rest} 分钟前` : `数据约 ${hours} 小时前`;
}

export function inferSleepStatus({ now = new Date(), sessions = [], sync = null, ownerTimeZone = "UTC", event = null }) {
  const sorted = [...sessions].sort((a, b) => a.endUtc - b.endUtc);
  const latest = sorted.at(-1);
  const window = sorted.length ? habitualSleepWindow(sorted, ownerTimeZone) : null;
  const base = {
    inferredAt: now.toISOString(),
    ownerTimeZone,
    freshness: freshnessLabel(sync, now),
    latestSession: latest
      ? {
          startUtc: new Date(latest.startUtc * 1000).toISOString(),
          endUtc: new Date(latest.endUtc * 1000).toISOString(),
          asleepHours: Math.round((latest.asleepSec / 3600) * 100) / 100,
        }
      : null,
    habitualWindow: window
      ? {
          startMinute: ((Math.round(window.start) % 1440) + 1440) % 1440,
          endMinute: ((Math.round(window.end) % 1440) + 1440) % 1440,
          onsetMinute: ((Math.round(window.onsetMean) % 1440) + 1440) % 1440,
          wakeMinute: ((Math.round(window.wakeMean) % 1440) + 1440) % 1440,
          sampleDays: window.sampleDays,
        }
      : null,
    latestEvent: event
      ? {
          eventType: event.eventType,
          occurredAt: event.occurredAt,
        }
      : null,
  };

  if (event) {
    const eventAgeHours = (now.getTime() / 1000 - event.occurredAt) / 3600;
    const sleepEvents = ["bedtime_start", "sleep_focus_on", "winding_down"];
    const wakeEvents = ["wake_up", "sleep_focus_off"];
    const latestEndSec = latest ? latest.endUtc : -Infinity;
    const currentlyInSession = latest ? latest.startUtc <= now.getTime() / 1000 && latest.endUtc >= now.getTime() / 1000 : false;

    if (
      sleepEvents.includes(event.eventType) &&
      eventAgeHours >= 0 &&
      eventAgeHours <= 14 &&
      latestEndSec <= event.occurredAt
    ) {
      return {
        ...base,
        state: "likely_asleep",
        label: eventAgeHours < 0.5 ? "准备入睡" : "可能正在睡",
        confidence: eventAgeHours < 0.5 ? 0.78 : 0.88,
        reasons: [
          `快捷指令事件 ${event.eventType} 于约 ${Math.max(1, Math.round(eventAgeHours * 60))} 分钟前触发`,
          "睡眠阶段明细待下一次健康数据同步补齐",
          base.freshness,
        ],
      };
    }
    if (
      wakeEvents.includes(event.eventType) &&
      eventAgeHours >= 0 &&
      eventAgeHours <= 14 &&
      !currentlyInSession &&
      latestEndSec <= event.occurredAt + 300
    ) {
      const justWoke = eventAgeHours <= 0.75;
      return {
        ...base,
        state: justWoke ? "just_woke" : "awake",
        label: justWoke ? "刚醒" : "清醒",
        confidence: 0.92,
        reasons: [
          `快捷指令事件 ${event.eventType} 于约 ${Math.max(1, Math.round(eventAgeHours * 60))} 分钟前触发`,
          base.freshness,
        ],
      };
    }
  }

  if (!latest) {
    return {
      ...base,
      state: "unknown",
      label: "数据不足",
      confidence: 0.2,
      reasons: ["还没有可用的睡眠 session", base.freshness],
    };
  }

  const latestStart = new Date(latest.startUtc * 1000);
  const latestEnd = new Date(latest.endUtc * 1000);
  const sinceWakeHours = hoursBetween(now, latestEnd);
  const nowMinute = minutesOfDayInTimeZone(now, ownerTimeZone);
  const inWindow = window ? isMinuteInWindow(nowMinute, window.start, window.end) : false;
  const syncLatest = sync?.sourceLatestAt || sync?.dataLatestAt || sync?.finishedAt;
  const syncAgeHours = syncLatest ? (now.getTime() / 1000 - syncLatest) / 3600 : Infinity;
  const windowReason = window
    ? `习惯睡眠窗口约 ${formatClockMinutes(window.start)}–${formatClockMinutes(window.end)}（${ownerTimeZone}）`
    : "历史样本不足，暂无习惯睡眠窗口";

  if (latestStart <= now && latestEnd >= now) {
    return {
      ...base,
      state: "asleep",
      label: "正在睡",
      confidence: 0.94,
      reasons: ["最新睡眠 session 覆盖当前时间", base.freshness],
    };
  }

  if (sinceWakeHours >= 0 && sinceWakeHours <= 0.75) {
    return {
      ...base,
      state: "just_woke",
      label: "刚醒",
      confidence: 0.9,
      reasons: [
        `最近一段睡眠在约 ${Math.max(1, Math.round(sinceWakeHours * 60))} 分钟前结束`,
        base.freshness,
      ],
    };
  }

  if (inWindow && sinceWakeHours > 2) {
    const stalePenalty = syncAgeHours > 6 ? 0.14 : syncAgeHours > 2 ? 0.07 : 0;
    return {
      ...base,
      state: "likely_asleep",
      label: "可能正在睡",
      confidence: Math.max(0.55, 0.82 - stalePenalty),
      reasons: [
        "当前处于习惯睡眠窗口内",
        `距上次醒来已约 ${sinceWakeHours.toFixed(1)} 小时`,
        windowReason,
        base.freshness,
      ],
    };
  }

  if (inWindow && syncAgeHours > 1.5 && sinceWakeHours > 1) {
    return {
      ...base,
      state: "likely_asleep",
      label: "可能正在睡",
      confidence: 0.68,
      reasons: [
        "当前处于习惯睡眠窗口内",
        "数据同步已停滞一段时间，没有新的清醒记录",
        windowReason,
        base.freshness,
      ],
    };
  }

  if (!inWindow) {
    return {
      ...base,
      state: "awake",
      label: "清醒",
      confidence: syncAgeHours <= 2 ? 0.84 : 0.66,
      reasons: [
        "当前不在习惯睡眠窗口内",
        `距上次醒来约 ${Math.max(0, sinceWakeHours).toFixed(1)} 小时`,
        windowReason,
        base.freshness,
      ],
    };
  }

  return {
    ...base,
    state: "awake",
    label: "大概率清醒",
    confidence: 0.62,
    reasons: [
      "虽在习惯睡眠窗口附近，但距上次醒来时间还不长",
      windowReason,
      base.freshness,
    ],
  };
}
