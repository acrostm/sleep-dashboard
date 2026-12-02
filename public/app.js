const visitorTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
let dashboard = null;
let selectedRange = 90;
let selectedAnalysis = "daily";

const $ = (selector) => document.querySelector(selector);

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function partsInTimeZone(date, timeZone = visitorTimeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour) % 24,
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

function dateKey(parts) {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function addDays(key, days) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + days * 86400000).toISOString().slice(0, 10);
}

function timeZoneOffsetMs(date) {
  const parts = partsInTimeZone(date);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function zonedTimeToUtc(parts) {
  const guess = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour || 0, parts.minute || 0, parts.second || 0);
  let utc = guess - timeZoneOffsetMs(new Date(guess));
  utc = guess - timeZoneOffsetMs(new Date(utc));
  return new Date(utc);
}

function localMidnightUtc(key) {
  const [year, month, day] = key.split("-").map(Number);
  return zonedTimeToUtc({ year, month, day, hour: 0, minute: 0, second: 0 });
}

function minutesOfDay(date) {
  const parts = partsInTimeZone(date);
  return parts.hour * 60 + parts.minute + parts.second / 60;
}

function sleepDateKey(date) {
  const parts = partsInTimeZone(date);
  const key = dateKey(parts);
  return parts.hour < 12 ? addDays(key, -1) : key;
}

function latestCompleteSleepDate() {
  const parts = partsInTimeZone(new Date());
  return addDays(dateKey(parts), parts.hour >= 12 ? -1 : -2);
}

function formatDateTime(unixSeconds) {
  if (!unixSeconds) return "--";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: visitorTimeZone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(unixSeconds * 1000));
}

function formatHours(hours) {
  if (!Number.isFinite(hours)) return "--";
  return `${hours.toFixed(1)} 小时`;
}

function circularMean(values) {
  if (!values.length) return null;
  let x = 0;
  let y = 0;
  for (const value of values) {
    const angle = ((value % 1440) / 1440) * Math.PI * 2;
    x += Math.cos(angle);
    y += Math.sin(angle);
  }
  let angle = Math.atan2(y / values.length, x / values.length);
  if (angle < 0) angle += Math.PI * 2;
  return (angle / (Math.PI * 2)) * 1440;
}

function circularStd(values) {
  const mean = circularMean(values);
  if (mean === null || values.length < 2) return null;
  const variance = values.reduce((sum, value) => {
    let diff = Math.abs((((value - mean) % 1440) + 1440) % 1440);
    if (diff > 720) diff = 1440 - diff;
    return sum + diff * diff;
  }, 0) / values.length;
  return Math.sqrt(variance);
}

function clock(minutes) {
  if (!Number.isFinite(minutes)) return "--:--";
  const normalized = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function groupSleepDays(sessions) {
  const groups = new Map();
  for (const session of sessions) {
    const key = sleepDateKey(new Date(session.startUtc * 1000));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(session);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, daySessions]) => ({
      date,
      sessions: daySessions,
      main: [...daySessions].sort((a, b) => b.asleepSec - a.asleepSec)[0],
      asleepSec: daySessions.reduce((sum, session) => sum + session.asleepSec, 0),
    }));
}

function selectedSleepDays() {
  const end = latestCompleteSleepDate();
  const start = addDays(end, -selectedRange + 1);
  const groups = groupSleepDays(dashboard.sessions).filter(
    (day) => day.date >= start && day.date <= end && day.asleepSec > 0,
  );
  return { start, end, groups };
}

function renderStatus() {
  const status = dashboard.status;
  $("#status-label").textContent = status.label;
  $("#status-confidence").textContent = `置信度 ${Math.round(status.confidence * 100)}%`;
  $("#status-dot").className = `status-dot ${status.state}`;
  $("#status-reasons").innerHTML = status.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join("");
  $("#sync-freshness").textContent = status.freshness;
  const sync = dashboard.sync;
  $("#sync-detail").textContent = sync
    ? `最近同步 ${formatDateTime(sync.finishedAt)} · ${sync.recordCount} 条 · ${sync.coverageComplete ? "覆盖完整" : "覆盖可能不完整"}`
    : "尚无同步记录";
}

function renderStats() {
  const { start, end, groups } = selectedSleepDays();
  $("#range-note").textContent = `统计 ${start} 至 ${end} 的完整睡眠日；有数据 ${groups.length}/${selectedRange} 天。`;
  const targetMinutes = dashboard.settings.targetSleepMinutes || 480;
  const totalAsleep = groups.reduce((sum, day) => sum + day.asleepSec, 0);
  const averageHours = groups.length ? totalAsleep / 3600 / groups.length : NaN;
  const onset = groups.map((day) => minutesOfDay(new Date(day.main.startUtc * 1000)));
  const wake = groups.map((day) => minutesOfDay(new Date(day.main.endUtc * 1000)));
  const efficiencies = dashboard.sessions.map((session) => session.efficiency).filter(Number.isFinite);
  const qualities = dashboard.sessions.map((session) => session.qualityScore).filter(Number.isFinite);
  const debt = groups.reduce(
    (sum, day) => sum + Math.max(0, targetMinutes - day.asleepSec / 60) / 60,
    0,
  );
  const stageTotal = dashboard.sessions.reduce(
    (acc, session) => {
      acc.deep += session.deepSec || 0;
      acc.rem += session.remSec || 0;
      acc.core += session.coreSec || 0;
      return acc;
    },
    { deep: 0, rem: 0, core: 0 },
  );
  const stageSum = stageTotal.deep + stageTotal.rem + stageTotal.core;
  const cards = [
    ["平均实睡", formatHours(averageHours), `目标 ${targetMinutes / 60} 小时 · 睡眠债 ${debt.toFixed(1)} 小时`],
    ["平均入睡 / 起床", `${clock(circularMean(onset))} / ${clock(circularMean(wake))}`, `入睡波动约 ${Math.round(circularStd(onset) || 0)} 分钟`],
    [
      "效率 / 质量",
      `${efficiencies.length ? (efficiencies.reduce((a, b) => a + b, 0) / efficiencies.length).toFixed(1) : "--"}% / ${qualities.length ? (qualities.reduce((a, b) => a + b, 0) / qualities.length).toFixed(0) : "--"}`,
      "设备估算，不等同医学测量",
    ],
    [
      "深睡 / REM",
      stageSum ? `${Math.round((stageTotal.deep / stageSum) * 100)}% / ${Math.round((stageTotal.rem / stageSum) * 100)}%` : "--",
      `平均每天 ${groups.length ? (groups.reduce((sum, day) => sum + day.sessions.length, 0) / groups.length).toFixed(1) : "--"} 段睡眠`,
    ],
  ];
  $("#stats-grid").innerHTML = cards
    .map(
      ([label, value, note]) => `
        <article class="stat-card">
          <span>${escapeHtml(label)}</span>
          <strong>${escapeHtml(value)}</strong>
          <small>${escapeHtml(note)}</small>
        </article>`,
    )
    .join("");
}

function timelineSegments() {
  const today = dateKey(partsInTimeZone(new Date()));
  const dates = Array.from({ length: selectedRange }, (_, index) =>
    addDays(today, index - selectedRange + 1),
  );
  const byDate = new Map(dates.map((date) => [date, { segments: [], asleepSec: 0 }]));

  for (const session of dashboard.sessions) {
    const start = new Date(session.startUtc * 1000);
    const end = new Date(session.endUtc * 1000);
    let cursor = start;
    while (cursor < end) {
      const key = dateKey(partsInTimeZone(cursor));
      const nextMidnight = localMidnightUtc(addDays(key, 1));
      const segmentEnd = end < nextMidnight ? end : nextMidnight;
      if (byDate.has(key)) {
        const startMinute = minutesOfDay(cursor);
        const endMinute = segmentEnd.getTime() === nextMidnight.getTime() ? 1440 : minutesOfDay(segmentEnd);
        const fraction = (segmentEnd - cursor) / Math.max(1, end - start);
        byDate.get(key).segments.push({ startMinute, endMinute });
        byDate.get(key).asleepSec += session.asleepSec * fraction;
      }
      cursor = segmentEnd;
    }
  }
  return dates.map((date) => ({ date, ...byDate.get(date) }));
}

function weekdayLabel(key) {
  const [year, month, day] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("zh-CN", { weekday: "short", timeZone: "UTC" }).format(
    new Date(Date.UTC(year, month - 1, day)),
  );
}

function renderTimeline() {
  const rows = timelineSegments().reverse();
  $("#timeline").innerHTML = rows
    .map((row) => {
      const segments = row.segments
        .map(
          (segment) =>
            `<span class="sleep-segment" style="left:${(segment.startMinute / 1440) * 100}%;width:${Math.max(0.15, ((segment.endMinute - segment.startMinute) / 1440) * 100)}%"></span>`,
        )
        .join("");
      return `
        <div class="timeline-row">
          <span class="timeline-date">${row.date.slice(5)} ${weekdayLabel(row.date)}</span>
          <span class="track"><span class="ideal-window"></span>${segments}</span>
          <span class="timeline-total">${row.asleepSec ? `${(row.asleepSec / 3600).toFixed(1)}h` : "--"}</span>
        </div>`;
    })
    .join("");
}

function renderTrend() {
  const end = latestCompleteSleepDate();
  const dates = Array.from({ length: 30 }, (_, index) => addDays(end, index - 29));
  const groups = new Map(groupSleepDays(dashboard.sessions).map((day) => [day.date, day]));
  $("#trend").innerHTML = dates
    .map((date) => {
      const hours = (groups.get(date)?.asleepSec || 0) / 3600;
      const height = Math.min(100, (hours / 12) * 100);
      return `
        <div class="trend-bar-wrap" title="${date}：${hours ? hours.toFixed(1) : "--"} 小时">
          <div class="trend-bar" style="height:${height}%"></div>
          <span class="trend-label">${date.slice(5)}</span>
        </div>`;
    })
    .join("");
}

function renderMarkdown(markdown) {
  const lines = String(markdown || "").split("\n");
  const html = [];
  let inList = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (inList) html.push("</ul>");
      inList = false;
      continue;
    }
    if (line.startsWith("## ")) {
      if (inList) html.push("</ul>");
      inList = false;
      html.push(`<h3>${escapeHtml(line.slice(3))}</h3>`);
    } else if (line.startsWith("- ")) {
      if (!inList) html.push("<ul>");
      inList = true;
      html.push(`<li>${escapeHtml(line.slice(2))}</li>`);
    } else {
      if (inList) html.push("</ul>");
      inList = false;
      html.push(`<p>${escapeHtml(line)}</p>`);
    }
  }
  if (inList) html.push("</ul>");
  return html.join("");
}

function renderAnalysis() {
  const analysis = dashboard.analyses.find((item) => item.periodType === selectedAnalysis);
  if (!analysis) {
    $("#analysis").innerHTML = '<p class="empty">这个周期的分析还没有生成，等待下一次同步或定时任务。</p>';
    return;
  }
  $("#analysis").innerHTML = `
    <p class="analysis-meta">${escapeHtml(analysis.title)} · 生成于 ${formatDateTime(analysis.generatedAt)} · ${escapeHtml(analysis.model)}</p>
    <p><strong>${escapeHtml(analysis.summary)}</strong></p>
    ${renderMarkdown(analysis.bodyMd)}`;
}

function render() {
  $("#timezone-line").textContent = `访问者时区：${visitorTimeZone} · 所有者时区：${dashboard.settings.ownerTimeZone} · 每 ${dashboard.settings.syncIntervalMinutes} 分钟同步`;
  renderStatus();
  renderStats();
  renderTimeline();
  renderTrend();
  renderAnalysis();
}

async function loadDashboard() {
  const response = await fetch("/api/dashboard?days=90", { credentials: "same-origin" });
  if (response.status === 401) {
    $("#loading").hidden = true;
    $("#dashboard-view").hidden = true;
    $("#login-view").hidden = false;
    return;
  }
  if (!response.ok) throw new Error(`Dashboard API failed: ${response.status}`);
  dashboard = await response.json();
  $("#loading").hidden = true;
  $("#login-view").hidden = true;
  $("#dashboard-view").hidden = false;
  render();
}

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#login-error").textContent = "";
  const password = new FormData(event.currentTarget).get("password");
  const response = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!response.ok) {
    $("#login-error").textContent = response.status === 429 ? "尝试次数过多，请稍后再试。" : "密码不正确。";
    return;
  }
  await loadDashboard();
});

$("#refresh-button").addEventListener("click", () => loadDashboard().catch(showError));
$("#event-setup-button").addEventListener("click", async () => {
  const box = $("#event-setup");
  const response = await fetch("/api/event-setup");
  if (!response.ok) { box.hidden = false; box.textContent = "获取失败，请先登录。"; return; }
  const setup = await response.json();
  box.hidden = false;
  box.textContent = `Health 同步接口（快捷指令用这个）\nPOST ${setup.shortcutEndpoint}\nAuthorization: ${setup.authorization}\nContent-Type: application/json\n请求体 JSON 字段 sleep = 每行「开始|结束|阶段」的合并文本\n\n事件接口（可选）\nPOST ${setup.endpoint}\n{"event":"bedtime_start"} / {"event":"wake_up"}`;
});
$("#logout-button").addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" });
  location.reload();
});

document.querySelectorAll("[data-range]").forEach((button) => {
  button.addEventListener("click", () => {
    selectedRange = Number(button.dataset.range);
    document.querySelectorAll("[data-range]").forEach((item) => item.classList.toggle("active", item === button));
    renderStats();
    renderTimeline();
  });
});

document.querySelectorAll("[data-analysis]").forEach((button) => {
  button.addEventListener("click", () => {
    selectedAnalysis = button.dataset.analysis;
    document.querySelectorAll("[data-analysis]").forEach((item) => item.classList.toggle("active", item === button));
    renderAnalysis();
  });
});

function showError(error) {
  $("#loading").hidden = false;
  $("#loading").textContent = `加载失败：${error.message}`;
}

loadDashboard().catch(showError);
setInterval(() => {
  if (dashboard) loadDashboard().catch(() => {});
}, 5 * 60 * 1000);
