---
name: sleep-muse-analyst
description: Fetch server-computed Apple Health sleep telemetry from https://sleep.jiachz.com, perform deep empathetic sleep trend analysis, evidence-based sleep-medicine guidance, and multi-factor sleep probability inference using Muse's LLM, then publish results back to the dashboard frontend.
---

# Sleep Dashboard · Muse AI Analyst Skill

Use this skill whenever the user asks about their sleep (e.g., "分析一下我的睡眠情况", "我现在是不是在睡觉？", "帮我看看最近睡得怎么样", "更新睡眠看板分析").

## Configuration

- **Dashboard URL**: `https://sleep.jiachz.com` (no Cloudflare Access, no password)
- **Bearer Token**: read from `$SLEEP_DASHBOARD_TOKEN` (or user's Muse memory/config; can be copied from the `快捷指令同步与事件推送设置` panel in the dashboard footer). Never commit real tokens to Git.

---

## Step 1: Fetch Server-Computed Sleep Context

Call `GET https://sleep.jiachz.com/api/ingest/muse/context`:

```bash
curl -sS -H "Authorization: Bearer $SLEEP_DASHBOARD_TOKEN" \
  "https://sleep.jiachz.com/api/ingest/muse/context"
```

Key fields returned:
- `ownerTimeZone`, `localTime`: owner's current local timezone & clock.
- `contextWatermark`: snapshot watermark of D1 sleep/event state when fetched—always pass this object back in `POST /api/ingest/muse/publish` so the server automatically rejects stale status writes if a new Shortcut sync arrived while you were thinking.
- `timingSignals`: elapsed hours since last sync (`hoursSinceLastSync`), elapsed hours since last sleep data upload (`hoursSinceLastSleepDataAt`), elapsed hours since last sleep ended (`hoursSinceLastSessionEnd`), minutes since last Shortcut event (`minutesSinceLastEvent`), `localClock`, `recent3DayAvgAsleepHours`, `recent3DayDebtHours`, `weeklyOnsetStdMinutes`, `weeklyAvgOnset`, `weeklyAvgWake`.
- `deterministicStatus`: heuristic baseline (`state`, `label`, `confidence`, `reasons`, `habitualWindow`, `latestSession`, `latestEvent`, `freshness`).
- `recentEvents`: recent iPhone Shortcut events (`bedtime_start`, `wake_up`, `sleep_focus_on`, `charging_on`, etc.).
- `recentDays`: last 14 sleep days (`date`, `asleepHours`, `inBedHours`, `efficiency`, `qualityScore`, `deepMinutes`, `remMinutes`, `coreMinutes`, `awakeMinutes`, `mainOnsetLocal`, `mainWakeLocal`, `sessions`).
- `healthSignals`: full Apple Health telemetry synced from iPhone (`realtime` with `stepsLast1h`, `stepsLast3h`, `stepsToday`, `latestHeartRate`, `hrAvgLast2h`, `hrMinLast2h`, `latestRestingHr`, `latestHrv`, `latestRespiratoryRate`, `latestBloodOxygen`, `latestWristTemp`, `lastWorkout`; plus `dailyHealth` 30-day table for correlating daytime activity/HRV/exercise with sleep quality).
- `periods`: server-computed `daily` (1d), `weekly` (7d), and `monthly` (30d) summaries with `metrics` and `baseline` comparison.

---

## Step 2: Multi-Factor Sleep Probability Inference (`statusAssessment`)

Use your full reasoning capability across **6 complementary criteria** (instead of relying on a single rule):

1. **Circadian Window & Regularity**: Compare `timingSignals.localClock` with `habitualWindow` and `weeklyAvgOnset` / `weeklyAvgWake`. Factor in `weeklyOnsetStdMinutes` (if std is small, e.g. <30m, bedtime is highly predictable; if large, be more nuanced).
2. **Homeostatic Sleep Drive (Time Awake + Sleep Debt)**: Check `hoursSinceLastSessionEnd` and `recent3DayDebtHours`. After 15–17+ hours awake or accumulated sleep debt, probability of falling asleep early rises; right after an 8h+ recovery sleep or daytime nap, probability of sleeping soon drops.
3. **Shortcut Event Chain**: Inspect `recentEvents` (`bedtime_start`, `sleep_focus_on`, `wake_up`, `charging_on`) and `minutesSinceLastEvent`. Recent `bedtime_start` / `sleep_focus_on` without a later `wake_up` strongly raises sleep probability; a recent `wake_up` resets it.
4. **Session Continuation & Morning Sync Lag**: Check `latestSession` end time AND `hoursSinceLastSleepDataAt`. **Critical**: If local clock is morning (`05:30–10:30` or near `weeklyAvgWake`), and `hoursSinceLastSessionEnd` is `14–22h` even though `hoursSinceLastSync` is tiny (heart rate synced before Apple Watch finalized overnight sleep stages), do NOT mistake Watch finalization lag for "awake 18h so sleeping now"—note the possible morning sync lag, lower confidence (`<= 0.65`), and use a shorter `validMinutes: 45`.
5. **Data Freshness Calibration**: Weigh `hoursSinceLastSync` and `hoursSinceLastSleepDataAt` into `confidence` (never claim 95%+ certainty if sleep data is stale; explain uncertainty transparently).
6. **Physiological & Activity Telemetry (`healthSignals.realtime`)**: When available, use real-time physiology as high-weight evidence—e.g. `stepsLast1h === 0` + `latestHeartRate` dropping near `latestRestingHr` + elevated `latestHrv` supports sleep; active steps (`stepsLast1h > 20`) or elevated heart rate / recent workout strongly confirms awake.

Output:
- `state`: `"asleep"` | `"likely_asleep"` | `"awake"` | `"just_woke"`
- `label`: natural Chinese status (e.g. `"正在熟睡"`, `"可能正在睡"`, `"清醒活动"`, `"刚醒不久"`)
- `sleepProbability`: integer `0`–`100`
- `confidence`: `0.05`–`0.99`
- `validMinutes`: `90` (use `45` if morning sleep stages may still be finalizing; server auto-invalidates immediately if a new sleep session, event, or 30+ new steps arrive)
- `reasons`: 3–5 concise, specific Chinese reasons citing the exact signals & freshness.

---

## Step 3: Deep, Empathetic AI Trend Insights (`analyses`)

You have full freedom to write **warm, human, insightful, and substantive** analysis—do NOT write dry one-liners!
Every `## 标题` in `bodyMd` automatically becomes an interactive tab on the dashboard, and every paragraph/bullet becomes a clean card (supports `**加粗**` emphasis).

### Guidelines
1. **Strict Grounding**: Every number, date, percentage, and duration MUST come from the server JSON (`periods`, `recentDays`, `timingSignals`, `deterministicStatus`).
2. **Missing Data != 0h**: If `daysWithData < daysRequested`, note sync/wear gaps—never treat missing days as 0h sleep.
3. **No Clinical Diagnosis**: Do NOT diagnose sleep disorders or prescribe medication/supplement dosages. You SHOULD give **evidence-based sleep-medicine / circadian-science guidance** (e.g., morning bright-light anchoring, sleep pressure & adenosine management, REM/deep-sleep preservation, caffeine cutoff, wind-down cues, social jetlag correction) tailored specifically to the user's actual numbers.
4. **Tone & Depth**: Warm, supportive, observant, and concrete—like a thoughtful personal sleep coach. Use 2–4 rich paragraphs or bullets per tab (`**小标题**：详细解读...`), covering `daily`, `weekly`, and `monthly`.

Recommended `##` sections:
- `## 核心洞察` — Warm, clear takeaway on overall sleep quality, recovery, and what stands out most.
- `## 深度趋势` — Detailed comparison vs baseline (`averageAsleepHours`, `averageEfficiency`, `deep/rem/core` balance, `sleepDebtHours`, best vs volatile days in `recentDays`).
- `## 异常与节律` — Bedtime/wake drift (`onsetStdMinutes`), awakenings/fragmentation, daytime naps, or sync coverage gaps.
- `## 睡眠医学建议` — Practical, evidence-based sleep-science recommendations and a concrete 3-day action plan tailored to their metrics.
- `## 数据限制` — Transparent note on Apple Health estimation, sync freshness, and non-diagnostic scope.

---

## Step 4: Publish Back to the Website & Reply

Always include `"contextWatermark"` copied directly from Step 1's response in `POST https://sleep.jiachz.com/api/ingest/muse/publish`:

```bash
curl -sS -X POST "https://sleep.jiachz.com/api/ingest/muse/publish" \
  -H "Authorization: Bearer $SLEEP_DASHBOARD_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "muse",
    "contextWatermark": <PASTE_CONTEXT_WATERMARK_JSON_HERE>,
    "statusAssessment": {
      "state": "awake",
      "label": "清醒",
      "sleepProbability": 10,
      "confidence": 0.9,
      "validMinutes": 90,
      "reasons": [
        "当前当地时间 19:45，距习惯入睡窗口（约 00:00）尚有 4 小时以上",
        "最近一次主睡眠已于 07:40 结束，日间清醒约 12 小时",
        "近 3 天平均实睡 7.6 小时，睡眠债较低，暂无提前补觉压力",
        "数据约 10 分钟前同步，时效性高"
      ]
    },
    "analyses": {
      "daily": {
        "summary": "昨晚实睡 7.6 小时，效率 94.2%，深睡与 REM 占比均衡，整体恢复充分。",
        "bodyMd": "## 核心洞察\n**恢复节奏很稳**：昨晚实睡 7.6 小时，睡眠效率达到 94.2%，比近 30 天基线更稳定……\n\n## 深度趋势\n...\n\n## 异常与节律\n...\n\n## 睡眠医学建议\n**1. 晨间自然光锚定节律**：...\n**2. 睡前 45 分钟降温与降光**：...\n\n## 数据限制\n以上基于 Apple Health 设备估算与服务端确定性指标生成，仅供参考，不构成医疗诊断。"
      },
      "weekly": { "summary": "...", "bodyMd": "..." },
      "monthly": { "summary": "...", "bodyMd": "..." }
    }
  }'
```

After publishing, reply warmly and concisely to the user in chat with the live sleep probability and key recommendations.
