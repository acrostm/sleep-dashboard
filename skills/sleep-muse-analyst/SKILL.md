---
name: sleep-muse-analyst
description: Fetch server-computed Apple Health sleep telemetry from https://sleep.jiachz.com, analyze sleep trends and real-time sleep probability using Muse's LLM, and publish structured insights & live sleep probability back to the dashboard frontend. Use whenever the user asks to analyze their sleep, check if they are currently sleeping, or update the sleep dashboard AI insights.
---

# Sleep Dashboard · Muse AI Analyst Skill

Use this skill when the user asks you to analyze their sleep (e.g., "分析一下我的睡眠情况", "我现在是不是在睡觉？", "更新睡眠看板分析").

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

The response JSON contains:
- `ownerTimeZone`, `localTime`: owner's current local timezone & time.
- `deterministicStatus`: baseline heuristic state (`state`, `label`, `confidence`, `reasons`, `habitualWindow`, `latestSession`, `latestEvent`, `freshness`).
- `sync`: latest sync run (`finishedAt`, `sourceLatestAt`, `dataLatestAt`, `message`).
- `recentEvents`: recent Shortcut events (`bedtime_start`, `wake_up`, `sleep_focus_on`, etc.).
- `recentDays`: last 14 sleep days (`date`, `asleepHours`, `inBedHours`, `efficiency`, `qualityScore`, `deepMinutes`, `remMinutes`, `coreMinutes`, `awakeMinutes`, `mainOnsetLocal`, `mainWakeLocal`).
- `periods`: server-computed `daily` (1d), `weekly` (7d), and `monthly` (30d) summaries with `metrics` and `baseline` comparison.

---

## Step 2: Analyze with Strict Grounding Rules

1. **Only cite server-computed numbers**: Every duration, percentage, score, onset/wake time, and delta MUST come directly from `periods`, `recentDays`, `deterministicStatus`, or `recentEvents`. Never invent dates or metrics.
2. **Missing data is NOT 0 hours**: If `daysWithData < daysRequested`, explain that missing days may be due to unsynced iPhone Shortcuts or unworn watch—never treat missing days as 0h sleep.
3. **No medical diagnosis**: Only offer practical, general sleep hygiene suggestions (consistent wake time, wind-down routine, light exposure, nap timing). Never diagnose disorders or recommend medication/supplement dosages.
4. **Assess Real-Time Sleep Probability (`statusAssessment`)**:
   - Weigh `localTime` against `habitualWindow` (`startMinute`–`endMinute`), `latestSession` end time, `recentEvents` (e.g., recent `bedtime_start` vs `wake_up`), and `deterministicStatus.freshness`.
   - Choose `state` from: `"asleep"`, `"likely_asleep"`, `"awake"`, `"just_woke"`.
   - Set `sleepProbability` (`0`–`100`, integer probability that the user is currently asleep) and `confidence` (`0.05`–`0.99`).
   - Write 2–4 concise `reasons` (in Chinese) explicitly citing the timing, event/session evidence, and data freshness.
5. **Write Period Insights (`analyses`)**:
   - Produce `daily`, `weekly`, and/or `monthly` analyses in Chinese.
   - `summary`: 1 concise sentence with key numbers.
   - `bodyMd`: Markdown using **exact** section headings so the dashboard's interactive tabs (`结论 / 趋势 / 异常 / 建议`) render cleanly:
     - `## 结论`
     - `## 趋势`
     - `## 异常`
     - `## 建议`
     - `## 数据限制`

---

## Step 3: Publish Results Back to the Website

`POST https://sleep.jiachz.com/api/ingest/muse/publish`:

```bash
curl -sS -X POST "https://sleep.jiachz.com/api/ingest/muse/publish" \
  -H "Authorization: Bearer $SLEEP_DASHBOARD_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "muse",
    "statusAssessment": {
      "state": "awake",
      "label": "清醒",
      "sleepProbability": 12,
      "confidence": 0.88,
      "validMinutes": 180,
      "reasons": [
        "当前当地时间为 19:35，早于习惯入睡窗口",
        "最近一次醒来在 07:40，日间活动状态稳定"
      ]
    },
    "analyses": {
      "daily": {
        "summary": "最近完整睡眠日实睡 7.6 小时，效率 94.2%，深睡与 REM 恢复结构充沛。",
        "bodyMd": "## 结论\n- ...\n\n## 趋势\n- ...\n\n## 异常\n- ...\n\n## 建议\n- ...\n\n## 数据限制\n- 以上基于 Apple Health 设备估算与服务端确定性指标生成，非医学诊断。"
      },
      "weekly": {
        "summary": "...",
        "bodyMd": "## 结论\n...\n## 趋势\n...\n## 异常\n...\n## 建议\n...\n## 数据限制\n..."
      },
      "monthly": {
        "summary": "...",
        "bodyMd": "## 结论\n...\n## 趋势\n...\n## 异常\n...\n## 建议\n...\n## 数据限制\n..."
      }
    }
  }'
```

Once `POST https://sleep.jiachz.com/api/ingest/muse/publish` returns `{"ok": true, ...}`:
- The homepage **3D bedroom** and **sleep probability badge** immediately reflect `statusAssessment` (until `validMinutes` expires or a newer sleep session/event arrives).
- The detailed dashboard's **AI 趋势洞察图谱** immediately displays Muse's `daily` / `weekly` / `monthly` insights.
- Reply concisely to the user summarizing the live sleep probability and key takeaways.
