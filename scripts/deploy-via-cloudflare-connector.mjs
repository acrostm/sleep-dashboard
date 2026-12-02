#!/usr/bin/env node
/**
 * Muse-specific deployment fallback.
 *
 * Normal deployment is Wrangler / GitHub Actions / Workers Builds. This script
 * exists for environments where Wrangler has no Cloudflare login but the Muse
 * Cloudflare connector is connected. It bundles the Worker with Wrangler
 * dry-run, uploads static assets through the Workers Assets API, creates or
 * reuses D1, applies the initial migration, uploads the Worker, enables
 * workers.dev, and sets the cron trigger.
 *
 * Secrets are read from an env file outside the repository and are never
 * printed.
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile =
  process.env.SLEEP_DASHBOARD_ENV_FILE ||
  path.join(os.homedir(), ".config", "sleep-dashboard", "env");

function loadEnv(file) {
  const values = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
  return values;
}

function contentType(file) {
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (file.endsWith(".json")) return "application/json";
  if (file.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}

function collectAssets(directory, base = "") {
  const assets = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    const relativePath = path.join(base, entry.name);
    if (entry.isDirectory()) {
      assets.push(...collectAssets(fullPath, relativePath));
    } else if (entry.isFile() && entry.name !== "_headers" && entry.name !== "_redirects") {
      const content = fs.readFileSync(fullPath);
      const extension = path.extname(relativePath).slice(1);
      const hash = crypto
        .createHash("sha256")
        .update(content.toString("base64") + extension)
        .digest("hex")
        .slice(0, 32);
      assets.push({
        path: `/${relativePath.replaceAll(path.sep, "/")}`,
        hash,
        size: content.length,
        contentType: contentType(relativePath),
        base64: content.toString("base64"),
      });
    }
  }
  return assets;
}

async function main() {
  const env = loadEnv(envFile);
  for (const key of ["DASHBOARD_PASSWORD", "INGEST_TOKEN", "SESSION_SECRET", "EVENT_TOKEN"]) {
    if (!env[key]) throw new Error(`Missing ${key} in ${envFile}`);
  }

  const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "sleep-dashboard-bundle-"));
  await execFileAsync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", outdir], {
    cwd: root,
    maxBuffer: 10 * 1024 * 1024,
    timeout: 180000,
  });

  const payload = {
    workerName: "sleep-dashboard",
    workerCode: fs.readFileSync(path.join(outdir, "index.js"), "utf8"),
    headersModule: fs.existsSync(path.join(root, "public", "_headers"))
      ? fs.readFileSync(path.join(root, "public", "_headers"), "utf8")
      : null,
    assets: collectAssets(path.join(root, "public")),
    migrationSql: fs.readFileSync(path.join(root, "migrations", "0001_initial.sql"), "utf8"),
    vars: {
      AI_MODEL: "@cf/meta/llama-3.1-8b-instruct-fast",
      OWNER_TIMEZONE: env.SLEEP_OWNER_TIMEZONE || "America/Vancouver",
      SYNC_INTERVAL_MINUTES: "30",
      TARGET_BEDTIME: "00:00",
      TARGET_SLEEP_MINUTES: "480",
    },
    secrets: {
      DASHBOARD_PASSWORD: env.DASHBOARD_PASSWORD,
      INGEST_TOKEN: env.INGEST_TOKEN,
      EVENT_TOKEN: env.EVENT_TOKEN,
      SESSION_SECRET: env.SESSION_SECRET,
      ...(env.ACCESS_ALLOWED_EMAIL
        ? { ACCESS_ALLOWED_EMAIL: env.ACCESS_ALLOWED_EMAIL }
        : {}),
    },
  };

  const code = `
async () => {
  const payload = ${JSON.stringify(payload)};
  const workerName = payload.workerName;
  const databases = await cloudflare.request({
    method: "GET",
    path: "/accounts/" + accountId + "/d1/database",
  });
  let database = (databases.result || []).find((item) => item.name === "sleep-dashboard-db");
  if (!database) {
    const created = await cloudflare.request({
      method: "POST",
      path: "/accounts/" + accountId + "/d1/database",
      body: { name: "sleep-dashboard-db", primary_location_hint: "wnam" },
    });
    database = created.result;
  }
  const databaseId = database.uuid || database.id;
  await cloudflare.request({
    method: "POST",
    path: "/accounts/" + accountId + "/d1/database/" + databaseId + "/query",
    body: { sql: payload.migrationSql },
  });

  const manifest = Object.fromEntries(
    payload.assets.map((asset) => [asset.path, { hash: asset.hash, size: asset.size }]),
  );
  const session = await cloudflare.request({
    method: "POST",
    path: "/accounts/" + accountId + "/workers/scripts/" + workerName + "/assets-upload-session",
    body: { manifest },
  });
  let completionJwt = session.result.jwt;
  const byHash = new Map(payload.assets.map((asset) => [asset.hash, asset]));
  for (const bucket of session.result.buckets || []) {
    const form = new FormData();
    for (const hash of bucket) {
      const asset = byHash.get(hash);
      form.append(hash, new Blob([asset.base64], { type: asset.contentType }), hash);
    }
    const response = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/workers/assets/upload?base64=true",
      {
        method: "POST",
        headers: { Authorization: "Bearer " + session.result.jwt },
        body: form,
      },
    );
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.success === false) {
      throw new Error("Asset upload failed: " + JSON.stringify(result.errors || result));
    }
    if (result.result && result.result.jwt) completionJwt = result.result.jwt;
  }

  const bindings = [
    { type: "d1", name: "DB", database_id: databaseId },
    { type: "ai", name: "AI" },
    { type: "assets", name: "ASSETS" },
    ...Object.entries(payload.vars).map(([name, text]) => ({ type: "plain_text", name, text })),
    ...Object.entries(payload.secrets).map(([name, text]) => ({ type: "secret_text", name, text })),
  ];
  const metadata = {
    main_module: "index.js",
    compatibility_date: "2026-12-01",
    bindings,
    assets: {
      jwt: completionJwt,
      config: {
        html_handling: "auto-trailing-slash",
        not_found_handling: "single-page-application",
        run_worker_first: ["/api/*"],
      },
    },
    observability: { enabled: true },
  };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append(
    "index.js",
    new Blob([payload.workerCode], { type: "application/javascript+module" }),
    "index.js",
  );
  if (payload.headersModule) {
    form.append("_headers", new Blob([payload.headersModule], { type: "text/plain" }), "_headers");
  }
  const uploaded = await cloudflare.request({
    method: "PUT",
    path: "/accounts/" + accountId + "/workers/scripts/" + workerName,
    body: form,
  });
  await cloudflare.request({
    method: "POST",
    path: "/accounts/" + accountId + "/workers/scripts/" + workerName + "/subdomain",
    body: { enabled: true, previews_enabled: false },
  });
  await cloudflare.request({
    method: "PUT",
    path: "/accounts/" + accountId + "/workers/scripts/" + workerName + "/schedules",
    body: [{ cron: "17 */6 * * *" }],
  });
  return {
    ok: true,
    workerName,
    databaseId,
    assets: payload.assets.length,
    uploadedAt: uploaded.result && uploaded.result.modified_on,
  };
}`;

  const cloudflareCli = process.env.CLOUDFLARE_CONNECTOR_CLI || "/opt/hatch/bin/cloudflare";
  const { stdout, stderr } = await execFileAsync(
    cloudflareCli,
    ["execute", "--arguments-json", JSON.stringify({ code })],
    { cwd: root, maxBuffer: 10 * 1024 * 1024, timeout: 300000 },
  );
  if (stderr) process.stderr.write(stderr);
  const result = JSON.parse(stdout);
  if (result.isError) {
    throw new Error(result.content?.[0]?.text || "Cloudflare connector deployment failed");
  }
  console.log(stdout.trim());
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
