import { ensureAnalyses } from "./analysis.js";
import {
  ensureSchema,
  getLatestAnalyses,
  getLatestSleepEvent,
  getLatestSync,
  getSessions,
  getSettings,
  setSetting,
} from "./db.js";
import { aggregateShortcutSessions, parseShortcutSleep } from "./shortcut.js";
import { inferSleepStatus } from "./status.js";
import { isValidTimeZone } from "./time.js";

const SESSION_COOKIE = "sleep_dashboard_session";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

function json(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(text) {
  const normalized = text.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function sha256Bytes(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

async function secretsEqual(a, b) {
  if (!a || !b) return false;
  const [hashA, hashB] = await Promise.all([sha256Bytes(String(a)), sha256Bytes(String(b))]);
  let diff = 0;
  for (let i = 0; i < hashA.length; i += 1) diff |= hashA[i] ^ hashB[i];
  return diff === 0;
}

async function signSession(env, expiresAt) {
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ exp: expiresAt })));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.SESSION_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${base64UrlEncode(new Uint8Array(signature))}`;
}

async function verifySession(env, token) {
  if (!env.SESSION_SECRET || !token) return false;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.SESSION_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(signature),
      new TextEncoder().encode(payload),
    );
    if (!valid) return false;
    const data = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload)));
    return Number(data.exp) > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

function cookieValue(request, name) {
  const cookie = request.headers.get("Cookie") || "";
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

async function isLoggedIn(request, env) {
  const accessEmail = request.headers.get("Cf-Access-Authenticated-User-Email");
  if (env.ACCESS_ALLOWED_EMAIL && accessEmail === env.ACCESS_ALLOWED_EMAIL) return true;
  return verifySession(env, cookieValue(request, SESSION_COOKIE));
}

async function hasIngestAuth(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return secretsEqual(token, env.INGEST_TOKEN);
}

async function hasEventAuth(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (env.EVENT_TOKEN && (await secretsEqual(token, env.EVENT_TOKEN))) return true;
  return secretsEqual(token, env.INGEST_TOKEN);
}

const EVENT_TYPES = new Set([
  "bedtime_start",
  "winding_down",
  "sleep_focus_on",
  "sleep_focus_off",
  "wake_up",
  "charging_on",
  "charging_off",
  "test_ping",
]);

async function handleEventIngest(request, env) {
  if (!(await hasEventAuth(request, env))) return json({ error: "Unauthorized" }, 401);
  const body = await request.json().catch(() => null);
  const eventType = String(body?.event || body?.eventType || "");
  if (!EVENT_TYPES.has(eventType)) return json({ error: "Unknown event type" }, 400);
  const now = Math.floor(Date.now() / 1000);
  const occurredAt = unixSeconds(body.occurredAt) || now;
  await env.DB.prepare(
    "INSERT INTO sleep_events(event_type, occurred_at, received_at, source, raw_json) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(eventType, occurredAt, now, body.source ? String(body.source).slice(0, 80) : "shortcuts", JSON.stringify(body).slice(0, 2000))
    .run();
  return json({ ok: true, event: eventType, occurredAt });
}

async function handleEventSetup(request, env) {
  if (!(await isLoggedIn(request, env))) return json({ error: "Unauthorized" }, 401);
  const url = new URL(request.url);
  return json({
    endpoint: `${url.origin}/api/ingest/event`,
    shortcutEndpoint: `${url.origin}/api/ingest/shortcut`,
    authorization: `Bearer ${env.EVENT_TOKEN || env.INGEST_TOKEN || ""}`,
    events: [...EVENT_TYPES],
  });
}

async function checkLoginRateLimit(request, env) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const ipHash = base64UrlEncode(await sha256Bytes(`${env.SESSION_SECRET || "local"}:${ip}`));
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare("SELECT * FROM auth_attempts WHERE ip_hash = ?")
    .bind(ipHash)
    .first();
  if (!row || now - row.window_start >= 15 * 60) {
    await env.DB.prepare(
      `INSERT INTO auth_attempts(ip_hash, window_start, count, updated_at)
       VALUES (?, ?, 1, ?)
       ON CONFLICT(ip_hash) DO UPDATE SET window_start = excluded.window_start, count = 1, updated_at = excluded.updated_at`,
    )
      .bind(ipHash, now, now)
      .run();
    return true;
  }
  if (row.count >= 10) return false;
  await env.DB.prepare(
    "UPDATE auth_attempts SET count = count + 1, updated_at = ? WHERE ip_hash = ?",
  )
    .bind(now, ipHash)
    .run();
  return true;
}

async function handleLogin(request, env) {
  if (!env.DASHBOARD_PASSWORD || !env.SESSION_SECRET) {
    return json({ error: "Dashboard secrets are not configured" }, 500);
  }
  if (!(await checkLoginRateLimit(request, env))) {
    return json({ error: "Too many login attempts" }, 429);
  }
  const body = await request.json().catch(() => ({}));
  if (!(await secretsEqual(body.password, env.DASHBOARD_PASSWORD))) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    return json({ error: "Invalid password" }, 401);
  }
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
  const token = await signSession(env, expiresAt);
  return json(
    { ok: true },
    200,
    {
      "Set-Cookie": `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`,
    },
  );
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function unixSeconds(value) {
  if (Number.isFinite(Number(value)) && Number(value) > 0) {
    const number = Number(value);
    return Math.floor(number > 100000000000 ? number / 1000 : number);
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function validateSession(input) {
  const startUtc = unixSeconds(input.startUtc ?? input.start_utc ?? input.start);
  const endUtc = unixSeconds(input.endUtc ?? input.end_utc ?? input.end);
  if (!input.id || !startUtc || !endUtc || endUtc <= startUtc) return null;
  const asleepSec = Math.max(0, Math.round(numberOrNull(input.asleepSec) || 0));
  return {
    id: String(input.id).slice(0, 200),
    startUtc,
    endUtc,
    sourceTimezone: input.sourceTimezone ? String(input.sourceTimezone).slice(0, 80) : null,
    asleepSec,
    inBedSec: Math.max(0, Math.round(numberOrNull(input.inBedSec) || endUtc - startUtc)),
    coreSec: Math.max(0, Math.round(numberOrNull(input.coreSec) || 0)),
    deepSec: Math.max(0, Math.round(numberOrNull(input.deepSec) || 0)),
    remSec: Math.max(0, Math.round(numberOrNull(input.remSec) || 0)),
    awakeSec: Math.max(0, Math.round(numberOrNull(input.awakeSec) || 0)),
    unspecifiedSec: Math.max(0, Math.round(numberOrNull(input.unspecifiedSec) || 0)),
    efficiency: numberOrNull(input.efficiency),
    qualityScore: numberOrNull(input.qualityScore),
    awakenings:
      input.awakenings === null || input.awakenings === undefined
        ? null
        : Math.round(Number(input.awakenings)),
    rawJson: input.raw ? JSON.stringify(input.raw).slice(0, 20000) : null,
  };
}

async function handleIngest(request, env, ctx) {
  if (!env.INGEST_TOKEN) return json({ error: "Ingest token is not configured" }, 500);
  if (!(await hasIngestAuth(request, env))) return json({ error: "Unauthorized" }, 401);

  const body = await request.json().catch(() => null);
  if (!body || !Array.isArray(body.sessions)) {
    return json({ error: "Expected JSON with sessions array" }, 400);
  }
  if (body.sessions.length > 1000) return json({ error: "Too many sessions" }, 413);

  const now = Math.floor(Date.now() / 1000);
  const sessions = body.sessions.map(validateSession).filter(Boolean);
  await insertSessions(env, sessions, now);
  if (isValidTimeZone(body.ownerTimeZone)) {
    await setSetting(env, "owner_timezone", body.ownerTimeZone);
  }
  const dataLatestAt = sessions.length ? Math.max(...sessions.map((session) => session.endUtc)) : null;
  const sourceLatestAt = unixSeconds(body.sourceLatestAt) || dataLatestAt;
  await recordSyncRun(env, {
    startedAt: unixSeconds(body.startedAt) || now,
    finishedAt: now,
    recordCount: sessions.length,
    coverageComplete: body.coverageComplete,
    dataLatestAt,
    sourceLatestAt,
    message: body.message ? String(body.message).slice(0, 500) : null,
  });
  ctx.waitUntil(ensureAnalyses(env).catch(() => {}));
  return json({ ok: true, accepted: sessions.length, rejected: body.sessions.length - sessions.length });
}

async function recordSyncRun(env, run) {
  await env.DB.prepare(
    `INSERT INTO sync_runs(
       started_at, finished_at, status, record_count, coverage_complete,
       data_latest_at, source_latest_at, message
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      run.startedAt,
      run.finishedAt,
      "success",
      run.recordCount,
      run.coverageComplete === undefined || run.coverageComplete === null ? null : run.coverageComplete ? 1 : 0,
      run.dataLatestAt,
      run.sourceLatestAt,
      run.message,
    )
    .run();
}

async function insertSessions(env, sessions, now) {
  const statements = sessions.flatMap((session) => [
    env.DB.prepare(
      "DELETE FROM sleep_sessions WHERE start_utc < ? AND end_utc > ?",
    ).bind(session.endUtc, session.startUtc),
    env.DB.prepare(
      `INSERT INTO sleep_sessions(
         id, start_utc, end_utc, source_timezone, asleep_sec, in_bed_sec,
         core_sec, deep_sec, rem_sec, awake_sec, unspecified_sec,
         efficiency, quality_score, awakenings, raw_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         start_utc = excluded.start_utc,
         end_utc = excluded.end_utc,
         source_timezone = excluded.source_timezone,
         asleep_sec = excluded.asleep_sec,
         in_bed_sec = excluded.in_bed_sec,
         core_sec = excluded.core_sec,
         deep_sec = excluded.deep_sec,
         rem_sec = excluded.rem_sec,
         awake_sec = excluded.awake_sec,
         unspecified_sec = excluded.unspecified_sec,
         efficiency = excluded.efficiency,
         quality_score = excluded.quality_score,
         awakenings = excluded.awakenings,
         raw_json = excluded.raw_json,
         updated_at = excluded.updated_at`,
    ).bind(
      session.id,
      session.startUtc,
      session.endUtc,
      session.sourceTimezone,
      session.asleepSec,
      session.inBedSec,
      session.coreSec,
      session.deepSec,
      session.remSec,
      session.awakeSec,
      session.unspecifiedSec,
      session.efficiency,
      session.qualityScore,
      session.awakenings,
      session.rawJson,
      now,
    ),
  ]);

  for (let index = 0; index < statements.length; index += 50) {
    await env.DB.batch(statements.slice(index, index + 50));
  }
}

async function handleShortcutIngest(request, env, ctx) {
  if (!(await hasEventAuth(request, env))) return json({ error: "Unauthorized" }, 401);
  const raw = await request.text();
  let sleepText = raw;
  try {
    const body = JSON.parse(raw);
    sleepText = body.sleep || body.samplesText || "";
  } catch {}
  const samples = parseShortcutSleep(sleepText);
  const sessions = aggregateShortcutSessions(samples);
  if (!sessions.length) return json({ error: "No valid sleep samples" }, 400);
  const now = Math.floor(Date.now() / 1000);
  await insertSessions(env, sessions, now);
  await recordSyncRun(env, {
    startedAt: now,
    finishedAt: now,
    recordCount: sessions.length,
    coverageComplete: null,
    dataLatestAt: Math.max(...sessions.map((session) => session.endUtc)),
    sourceLatestAt: now,
    message: "shortcuts health sync",
  });
  ctx.waitUntil(ensureAnalyses(env).catch(() => {}));
  return json({ ok: true, samples: samples.length, sessions: sessions.length });
}

async function handleDashboard(request, env) {
  if (!(await isLoggedIn(request, env))) return json({ error: "Unauthorized" }, 401);
  const url = new URL(request.url);
  const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days") || 90)));
  const now = new Date();
  const sinceUtc = Math.floor(now.getTime() / 1000) - days * 24 * 60 * 60;
  const statusSinceUtc = Math.floor(now.getTime() / 1000) - 45 * 24 * 60 * 60;
  const [sessions, statusSessions, sync, analyses, settings, latestEvent] = await Promise.all([
    getSessions(env, { sinceUtc, limit: 2000 }),
    getSessions(env, { sinceUtc: statusSinceUtc, limit: 1000 }),
    getLatestSync(env),
    getLatestAnalyses(env),
    getSettings(env),
    getLatestSleepEvent(env),
  ]);

  return json({
    generatedAt: now.toISOString(),
    days,
    sessions: sessions.map((session) => ({
      ...session,
      startIso: new Date(session.startUtc * 1000).toISOString(),
      endIso: new Date(session.endUtc * 1000).toISOString(),
    })),
    sync,
    analyses,
    settings,
    status: inferSleepStatus({
      now,
      sessions: statusSessions,
      sync,
      ownerTimeZone: settings.ownerTimeZone,
      event: latestEvent,
    }),
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/health") {
        return json({
          ok: true,
          service: "sleep-dashboard",
          configured: {
            dashboardPassword: Boolean(env.DASHBOARD_PASSWORD),
            cloudflareAccess: Boolean(env.ACCESS_ALLOWED_EMAIL),
            ingestToken: Boolean(env.INGEST_TOKEN),
            eventToken: Boolean(env.EVENT_TOKEN),
            sessionSecret: Boolean(env.SESSION_SECRET),
            database: Boolean(env.DB),
            ai: Boolean(env.AI),
          },
        });
      }

      if (url.pathname.startsWith("/api/")) {
        await ensureSchema(env);
        if (url.pathname === "/api/login" && request.method === "POST") {
          return handleLogin(request, env);
        }
        if (url.pathname === "/api/logout" && request.method === "POST") {
          return json(
            { ok: true },
            200,
            {
              "Set-Cookie": `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
            },
          );
        }
        if (url.pathname === "/api/dashboard" && request.method === "GET") {
          return handleDashboard(request, env);
        }
        if (url.pathname === "/api/ingest/sleep" && request.method === "POST") {
          return handleIngest(request, env, ctx);
        }
        if (url.pathname === "/api/ingest/shortcut" && request.method === "POST") {
          return handleShortcutIngest(request, env, ctx);
        }
        if (url.pathname === "/api/ingest/event" && request.method === "POST") {
          return handleEventIngest(request, env);
        }
        if (url.pathname === "/api/event-setup" && request.method === "GET") {
          return handleEventSetup(request, env);
        }
        if (url.pathname === "/api/analyses/regenerate" && request.method === "POST") {
          if (!(await isLoggedIn(request, env)) && !(await hasIngestAuth(request, env))) {
            return json({ error: "Unauthorized" }, 401);
          }
          const generated = await ensureAnalyses(env, { force: true });
          return json({ ok: true, generated });
        }
        return json({ error: "Not found" }, 404);
      }

      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Sleep Dashboard", { headers: { "Content-Type": "text/plain" } });
    } catch (error) {
      console.error(error);
      return json({ error: "Internal server error" }, 500);
    }
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await ensureSchema(env);
        await ensureAnalyses(env);
      })(),
    );
  },
};
