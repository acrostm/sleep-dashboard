#!/usr/bin/env node
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import {
  addDaysToDateKey,
  dateKeyInTimeZone,
  isValidTimeZone,
  parseLocalDateTime,
} from "../src/time.js";

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  const args = { days: 90, dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--days") args.days = Number(argv[++index]);
    else if (arg === "--url") args.url = argv[++index];
    else if (arg === "--owner-timezone") args.ownerTimeZone = argv[++index];
    else if (arg === "--env-file") args.envFile = argv[++index];
    else if (arg === "--help") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function loadEnvFile(path) {
  if (!path || !existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(trimmed);
    if (!match) continue;
    const [, key, rawValue] = match;
    if (process.env[key] === undefined) {
      process.env[key] = rawValue.replace(/^['"]|['"]$/g, "");
    }
  }
}

function parseJsonOutput(stdout) {
  const start = stdout.indexOf("{");
  if (start < 0) throw new Error("Command did not return JSON");
  return JSON.parse(stdout.slice(start));
}

async function runHealthCli(healthCli, args) {
  const { stdout } = await execFileAsync(healthCli, args, {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 120000,
  });
  return parseJsonOutput(stdout);
}

function seconds(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.round(number)) : 0;
}

function normalizeRecord(record) {
  const timeZone = isValidTimeZone(record.timezone) ? record.timezone : "UTC";
  const start = parseLocalDateTime(record.start_datetime, timeZone);
  const end = parseLocalDateTime(record.end_datetime, timeZone);
  if (!record.id || !start || !end || end <= start) return null;

  const coreSec = seconds(record.sleep_core_duration_sec);
  const deepSec = seconds(record.sleep_deep_duration_sec);
  const remSec = seconds(record.sleep_rem_duration_sec);
  const unspecifiedSec = seconds(record.sleep_asleep_unspecified_duration_sec);
  const asleepSec = coreSec + deepSec + remSec + unspecifiedSec;

  return {
    id: record.id,
    startUtc: Math.floor(start.getTime() / 1000),
    endUtc: Math.floor(end.getTime() / 1000),
    sourceTimezone: record.timezone || timeZone,
    asleepSec,
    inBedSec: Math.floor((end.getTime() - start.getTime()) / 1000),
    coreSec,
    deepSec,
    remSec,
    awakeSec: seconds(record.sleep_awake_duration_sec),
    unspecifiedSec,
    efficiency: Number.isFinite(Number(record.sleep_efficiency))
      ? Number(record.sleep_efficiency)
      : null,
    qualityScore: Number.isFinite(Number(record.quality_score))
      ? Number(record.quality_score)
      : null,
    awakenings: Number.isFinite(Number(record.number_of_awakenings))
      ? Math.round(Number(record.number_of_awakenings))
      : null,
    raw: record,
  };
}

async function sourceLatestAt(healthCli) {
  try {
    const status = await runHealthCli(healthCli, ["status", "--provider", "healthkit"]);
    const timestamps = (status.categories || [])
      .map((category) => Date.parse(category.latest_datetime))
      .filter(Number.isFinite);
    return timestamps.length ? Math.floor(Math.max(...timestamps) / 1000) : null;
  } catch {
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: node scripts/sync-apple-health.mjs [--days 90] [--dry-run] [--url URL] [--owner-timezone IANA] [--env-file PATH]",
    );
    return;
  }

  loadEnvFile(args.envFile || process.env.SLEEP_DASHBOARD_ENV_FILE);
  const days = Math.min(365, Math.max(1, Number(args.days || 90)));
  const ownerTimeZone =
    args.ownerTimeZone || process.env.SLEEP_OWNER_TIMEZONE || "America/Vancouver";
  if (!isValidTimeZone(ownerTimeZone)) throw new Error(`Invalid owner timezone: ${ownerTimeZone}`);

  const dashboardUrl = (args.url || process.env.SLEEP_DASHBOARD_URL || "").replace(/\/$/, "");
  const ingestToken = process.env.SLEEP_DASHBOARD_INGEST_TOKEN;
  if (!args.dryRun && !dashboardUrl) throw new Error("Missing SLEEP_DASHBOARD_URL");
  if (!args.dryRun && !ingestToken) throw new Error("Missing SLEEP_DASHBOARD_INGEST_TOKEN");

  const healthCli = process.env.HEALTH_CLI_PATH || "/opt/hatch/bin/health-cli";
  const today = dateKeyInTimeZone(new Date(), ownerTimeZone);
  const startDate = addDaysToDateKey(today, -days - 1);
  const endDate = addDaysToDateKey(today, 1);
  const startedAt = Math.floor(Date.now() / 1000);

  const result = await runHealthCli(healthCli, [
    "query",
    "sessions",
    "--provider",
    "healthkit",
    "--category",
    "sleep",
    "--start-date",
    startDate,
    "--end-date",
    endDate,
  ]);

  const cutoff = Math.floor(Date.now() / 1000) - days * 24 * 60 * 60;
  const sessions = (result.records || [])
    .map(normalizeRecord)
    .filter((session) => session && session.endUtc >= cutoff)
    .sort((a, b) => a.startUtc - b.startUtc);
  const warningDates = result.coverage?.warning?.match(/\d{4}-\d{2}-\d{2}/g) || [];
  const coverageComplete =
    Boolean(result.coverage?.complete) ||
    (warningDates.length > 0 && warningDates.every((date) => date >= today));
  const payload = {
    startedAt,
    ownerTimeZone,
    coverageComplete,
    sourceLatestAt: await sourceLatestAt(healthCli),
    sessions,
  };

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          dryRun: true,
          days,
          startDate,
          endDate,
          coverageComplete: payload.coverageComplete,
          sessions: sessions.length,
          earliest: sessions[0] ? new Date(sessions[0].startUtc * 1000).toISOString() : null,
          latest: sessions.at(-1) ? new Date(sessions.at(-1).endUtc * 1000).toISOString() : null,
          sourceLatestAt: payload.sourceLatestAt
            ? new Date(payload.sourceLatestAt * 1000).toISOString()
            : null,
        },
        null,
        2,
      ),
    );
    return;
  }

  const response = await fetch(`${dashboardUrl}/api/ingest/sleep`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ingestToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Ingest failed (${response.status}): ${text.slice(0, 500)}`);
  }
  console.log(
    JSON.stringify({
      ok: true,
      days,
      coverageComplete: payload.coverageComplete,
      sessions: sessions.length,
      response: JSON.parse(text),
    }),
  );
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 1;
});
