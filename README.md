# Sleep Dashboard

Apple Health 睡眠时间轴、统计看板、当前状态推测和日/周/月 AI 趋势分析，部署在 Cloudflare Workers + D1。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/acrostm/sleep-dashboard)

> 项目背景、需求、架构、数据源和交接规则见 [`docs/PROJECT.md`](docs/PROJECT.md)。其他 Agent 接手前先读 [`AGENTS.md`](AGENTS.md)。

## 功能

- 最近 90 天睡眠时间轴，按访问者时区显示；
- 7/30/90 天平均时长、入睡/起床、效率、质量、阶段占比、规律性和睡眠债；
- 激进版当前状态推测，展示置信度、依据和数据新鲜度；
- 每日、每周、每月 AI 趋势分析，AI 失败时自动降级为规则摘要；
- Cloudflare D1 持久化；
- 看板密码登录，并可叠加 Cloudflare Access 邮箱一次性 PIN；数据写入使用独立 Bearer Token；
- GitHub 推送后通过 Actions 自动部署到 Cloudflare。

## 架构边界

Cloudflare 不能直接读取 Apple Health。数据链路是：

```text
Apple Health -> iPhone 同步到 Muse -> health-cli
  -> scripts/sync-apple-health.mjs
  -> Cloudflare Worker / D1
```

同步脚本默认每 30 分钟运行一次，拉取最近 90 天。页面和 AI 分析都在 Cloudflare 上，不需要单独服务器。

## 一键部署

点击上方 Deploy to Cloudflare 按钮后，Cloudflare 会克隆仓库、创建 D1 等资源、提示填写 Secrets，并配置 Workers Builds。需要填写：

- `DASHBOARD_PASSWORD`：打开看板的密码；
- `INGEST_TOKEN`：同步脚本写入数据用的高熵 Token；
- `SESSION_SECRET`：登录 Cookie 签名密钥。

如果仓库是私有的，公开 Deploy Button 可能无法克隆；此时请在 Cloudflare Dashboard 导入私有仓库，或使用下面的 GitHub Actions 部署。

## GitHub Actions 自动部署

推送到 `main` 分支后，`.github/workflows/deploy.yml` 会运行测试、应用 D1 migrations 并部署 Worker。需要在 GitHub Secrets 配置：

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

API Token 只授予部署 Worker 和 D1 所需的最小权限。

## 本地开发

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev -- --local
npm test
```

本地 `--local` 会禁用远程 AI 绑定，分析模块会使用规则摘要降级。

## 数据同步

在能运行 `health-cli` 的 Muse 环境中配置：

```bash
export SLEEP_DASHBOARD_URL="https://sleep-dashboard.<your-subdomain>.workers.dev"
export SLEEP_DASHBOARD_INGEST_TOKEN="<INGEST_TOKEN>"
export SLEEP_OWNER_TIMEZONE="America/Vancouver"
node scripts/sync-apple-health.mjs --days 90
```

先 dry-run 检查数据范围：

```bash
node scripts/sync-apple-health.mjs --dry-run --days 90
```

## 手动部署

```bash
npm test
npm run deploy
```

`npm run deploy` 会先应用远程 D1 migrations，再部署 Worker。生产 Secrets 使用 Wrangler 或 Cloudflare Dashboard 设置，不要写进仓库。

## 隐私

真实睡眠数据、密码和 Token 不得提交到 GitHub。页面和读取 API 需要登录，写入 API 需要独立 Token。AI 只接收聚合统计指标，不接收姓名、邮箱或地址。
