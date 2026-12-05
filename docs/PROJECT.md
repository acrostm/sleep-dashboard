# Sleep Dashboard 项目说明

> 这份文档是项目的长期交接说明。后续无论由人还是其他 Agent 接手，都应先读完本文，再改代码、部署或数据同步逻辑。

## 1. 项目背景

项目所有者希望有一个可以随时打开的睡眠页面，用来查看：

- 过去一段时间的睡眠时间轴；
- 睡眠时长、入睡/起床时间、效率、质量等统计；
- 当前大概率是清醒、正在睡，还是刚醒；
- 每日、每周、每月的睡眠趋势分析。

此前获取 Apple Health 数据比较困难。现在 Muse 环境已经可以通过已同步的 Apple Health 数据读取睡眠 session，因此项目的数据入口已经打通。项目不希望再单独维护一台服务器，页面、API、持久化和 AI 分析都部署在 Cloudflare 上。

一个必须长期记住的边界是：**Cloudflare 不能直接读取 Apple Health**。Apple Health 数据先由 iPhone 同步到 Muse，Muse 环境中的同步脚本再把标准化后的数据推送到 Cloudflare。因此系统是“Cloudflare 托管 + Muse 数据桥”，不是纯 Cloudflare 数据采集。

## 2. 已确认的产品决策

以下决策已经由项目所有者确认，不要在没有新指令时擅自改变：

| 项目 | 决策 |
| --- | --- |
| 数据同步频率 | 先每 30 分钟一次，后续可配置调整 |
| 历史范围 | 页面默认展示最近 90 天 |
| 托管方式 | 部署到 Cloudflare，不单独部署服务器 |
| 数据持久化 | 使用 Cloudflare D1 保存睡眠 session、同步状态和分析结果 |
| AI 分析 | 提供每日、每周、每月睡眠健康趋势分析 |
| 显示时区 | 按访问者浏览器时区自动转换显示 |
| 当前状态 | 使用激进版推测，直接给出清醒/可能在睡/刚醒等判断，同时展示依据和置信度 |
| 代码托管 | 放入 GitHub 新仓库 |
| 部署方式 | 支持一键部署到 Cloudflare，并支持代码推送后自动同步部署 |
| 项目文档 | 仓库内保留背景、目标、需求、技术栈、数据源和交接说明 |

## 3. 目标与非目标

### 3.1 目标

1. **看清节律**：用 24 小时时间轴展示每天的睡眠片段，能直观看出分段睡、昼夜漂移和作息规律性。
2. **看清趋势**：统计最近 7 天、30 天、90 天的平均时长、入睡/起床时间、效率、质量分和睡眠债。
3. **准实时状态**：每 30 分钟同步一次数据，并基于最新 session、数据新鲜度和历史作息推测当前状态。
4. **自动复盘**：自动生成日、周、月趋势分析，指出变化、异常和可执行的小调整。
5. **易部署、易交接**：GitHub 仓库包含完整代码、迁移、部署配置和文档，其他 Agent 可以按文档继续开发。

### 3.2 非目标

- 不做医疗诊断，不替代医生意见。
- 不承诺秒级或分钟级“正在睡”检测。Apple Health 数据存在 iPhone 同步延迟，睡眠 session 也可能在醒来后才完整。
- 不把原始健康数据提交到 GitHub。
- 不为了页面展示而单独维护 VPS 或常驻服务器。
- 第一版不做多用户系统；这是单人个人看板。

## 4. 需求说明

### 4.1 页面需求

页面至少包含以下模块：

1. **当前状态卡**
   - 状态：清醒、可能正在睡、刚醒、数据不足；
   - 置信度：高/中/低或百分比；
   - 判断依据：最近一段睡眠、距上次醒来多久、数据更新时间、是否处于习惯睡眠窗口；
   - 数据新鲜度：最近一次成功同步时间、Apple Health 数据最新时间。

2. **睡眠时间轴**
   - 默认最近 90 天，可切换 7/30/90 天；
   - 每行一天，横轴 0–24 小时；
   - 睡眠片段用色块表示，跨午夜片段拆到相邻两天；
   - 显示理想睡眠窗口参照带，默认 00:00–08:00；
   - 每行显示当日实睡总时长；
   - 所有日期和时刻按访问者浏览器时区显示。

3. **统计看板**
   - 最近 7/30/90 天平均实睡时长；
   - 平均入睡、平均起床时间；
   - 平均睡眠效率、平均质量分；
   - 深睡、REM、核心睡眠占比；
   - 入睡时间规律性；
   - 相对 8 小时目标的累计睡眠债；
   - 每日时长趋势图和入睡时间分布。

4. **AI 趋势分析**
   - 每日分析：最近一个完整睡眠日与此前基线对比；
   - 每周分析：最近 7 个睡眠日的趋势、规律性和异常日；
   - 每月分析：最近 30 个睡眠日的长期趋势；
   - 分析必须基于确定性统计指标生成，不允许模型编造数据；
   - 明确写出数据覆盖范围和缺失情况；
   - 只给一般睡眠卫生建议，不做诊断或处方。

5. **访问保护**
   - 睡眠数据属于敏感个人数据，页面和读取 API 默认需要登录；
   - 支持看板密码登录（HttpOnly 签名 Cookie），生产环境也可以用 Cloudflare Access 邮箱一次性 PIN 作为外层登录；启用 Access 时，Worker 只接受 `ACCESS_ALLOWED_EMAIL` 对应的已认证邮箱；
   - 数据写入 API 使用独立 Bearer Token；
   - 密码、Token、Cookie 签名密钥只放 Cloudflare Secrets 和本地未提交的环境文件。

### 4.2 数据需求

- 同步最近 90 天 Apple Health 睡眠 session；
- 每条 session 至少保存：
  - 原始 ID；
  - UTC 开始/结束时间；
  - 原始记录时区；
  - 实睡时长、在床时长；
  - 核心、深睡、REM、清醒、未分类睡眠时长；
  - 睡眠效率、质量分、醒来次数；
  - 原始 JSON（便于以后补字段，但不得进入 Git）；
  - 最近更新时间。
- 同步必须幂等：同一 session 重复推送只更新，不重复计数。
- 页面查询最近 90 天；D1 中可以保留更久数据，但默认不展示。是否自动删除旧数据由后续隐私策略决定，第一版不自动删除。
- 缺失数据表示“未同步或未记录”，不能当作 0 小时睡眠。

### 4.3 非功能需求

- 页面在手机和桌面浏览器都可读；
- API 返回 UTC 时间，前端负责访问者时区转换；
- 同步失败不能覆盖已有好数据；
- AI 生成失败时保留上一版分析，并可降级为确定性统计摘要；
- 部署配置、数据库迁移和回滚说明必须进仓库；
- 所有密钥不得提交到 GitHub。

## 5. 数据源

### 5.1 Apple Health 数据链路

```text
Apple Watch / iPhone
        ↓
Apple Health
        ↓ iPhone 同步
Muse 已同步健康数据
        ↓ health-cli
Muse 环境中的同步脚本
        ↓ HTTPS + Bearer Token
Cloudflare Worker 写入 API
        ↓
Cloudflare D1
        ↓
看板页面 / AI 分析
```

在 Muse 环境中，睡眠 session 的读取命令形态为：

```bash
/opt/hatch/bin/health-cli query sessions \
  --provider healthkit \
  --category sleep \
  --start-date YYYY-MM-DD \
  --end-date YYYY-MM-DD
```

同步脚本位于 `scripts/sync-apple-health.mjs`。它负责：

1. 计算最近 90 天日期范围；
2. 调用 `health-cli`；
3. 检查 coverage；
4. 把每条记录的本地时间按记录自带 `timezone` 转成 UTC；
5. 计算实睡时长等派生字段；
6. 推送到 Worker 的 `/api/ingest/sleep`；
7. 输出一条机器可读的同步结果，供定时任务判断成功或失败。

### 5.2 时区语义

这是本项目最容易出错的地方：

- `health-cli` 返回的 `start_datetime` / `end_datetime` 是记录时区下的本地时间；
- 每条记录都有自己的 `timezone` 字段，转换时必须使用该字段，不能假设用户当前时区；
- 例如记录时区为 `Asia/Shanghai`、用户实际在温哥华时，记录时间是北京时间；两者时差会随日期和夏令时规则变化，必须用 IANA 时区库转换，不能写死固定小时数；
- D1 只保存 UTC 时间戳；
- 前端使用 `Intl.DateTimeFormat().resolvedOptions().timeZone` 获取访问者时区，再把 UTC 转成本地显示；
- 当前状态推测使用“所有者时区”，该时区由同步脚本随数据一起推送，避免访问者在其他时区时把状态判断带偏。

### 5.3 数据新鲜度与限制

- iPhone 离线、Muse App 未同步或健康权限变化时，数据会停滞；
- 页面必须显示最近同步时间和数据最新时间；
- coverage 不完整时，统计和 AI 分析要标注数据不完整；
- Apple Health 的睡眠阶段、效率和质量分是设备估算，不是医学测量。

## 6. 技术栈

| 层 | 技术 | 说明 |
| --- | --- | --- |
| 前端 | 原生 HTML/CSS/JavaScript | 单页看板，无构建步骤，降低交接成本 |
| API | Cloudflare Workers | 同一 Worker 同时服务页面和 API |
| 数据库 | Cloudflare D1 | 保存 session、同步记录、AI 分析 |
| AI | Cloudflare Workers AI | 基于统计指标生成中文趋势分析；失败时降级为规则摘要 |
| 数据桥 | Node.js 脚本 + Muse 定时任务 | 每 30 分钟从 Apple Health 同步到 Worker |
| 代码托管 | GitHub | 新仓库保存代码、迁移和文档 |
| 自动部署 | GitHub Actions + Wrangler，或 Cloudflare Workers Builds | 推送主分支后自动部署 |
| 一键部署 | Deploy to Cloudflare 按钮 | 仓库公开时可从 README 一键克隆、配置资源并部署 |
| 本地开发 | Wrangler | `wrangler dev`、D1 本地迁移和测试 |

第一版刻意不引入 React/Vue 和图表库。原因是页面规模不大，原生实现更容易审计、部署和交给其他 Agent。后续如果交互明显复杂化，再评估框架迁移。

## 7. 系统架构

```text
┌──────────────────────────────┐
│ Muse 环境                   │
│ - health-cli 读取 Apple Health │
│ - sync-apple-health.mjs       │
│ - 每 30 分钟定时任务           │
└──────────────┬───────────────┘
               │ POST /api/ingest/sleep
               │ Authorization: Bearer INGEST_TOKEN
               ▼
┌──────────────────────────────┐
│ Cloudflare Worker             │
│ - 登录与 Cookie               │
│ - 页面与静态资源               │
│ - /api/dashboard              │
│ - /api/ingest/sleep           │
│ - 状态推测                     │
│ - AI 分析生成                  │
└───────┬──────────────┬───────┘
        │              │
        ▼              ▼
┌──────────────┐ ┌──────────────┐
│ D1           │ │ Workers AI   │
│ sessions     │ │ 日/周/月分析  │
│ sync_runs    │ └──────────────┘
│ analyses     │
└──────────────┘

GitHub 仓库 ── push ──> GitHub Actions / Workers Builds ──> Cloudflare 部署
```

## 8. 数据模型

### 8.1 `sleep_sessions`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PK | Apple Health session ID |
| `start_utc` | INTEGER | 开始时间，Unix 秒 |
| `end_utc` | INTEGER | 结束时间，Unix 秒 |
| `source_timezone` | TEXT | 原始记录时区 |
| `asleep_sec` | INTEGER | 实睡秒数 |
| `in_bed_sec` | INTEGER | 在床秒数 |
| `core_sec` | INTEGER | 核心睡眠秒数 |
| `deep_sec` | INTEGER | 深睡秒数 |
| `rem_sec` | INTEGER | REM 秒数 |
| `awake_sec` | INTEGER | 睡眠中清醒秒数 |
| `unspecified_sec` | INTEGER | 未分类睡眠秒数 |
| `efficiency` | REAL | 睡眠效率百分比 |
| `quality_score` | REAL | 质量分 |
| `awakenings` | INTEGER | 醒来次数 |
| `raw_json` | TEXT | 原始记录 JSON |
| `updated_at` | INTEGER | 最近写入时间，Unix 秒 |

### 8.2 `sync_runs`

保存每次同步的开始/结束时间、状态、记录数、coverage、数据最新时间和错误信息。页面用它显示数据新鲜度，排障时用它判断是 iPhone 没同步、脚本失败，还是 Worker 写入失败。

### 8.3 `analyses`

| 字段 | 说明 |
| --- | --- |
| `period_type` | `daily` / `weekly` / `monthly` |
| `period_start_utc` / `period_end_utc` | 分析覆盖范围 |
| `generated_at` | 生成时间 |
| `model` | Workers AI 模型名或 `deterministic-fallback` |
| `title` | 标题 |
| `summary` | 一句话结论 |
| `body_md` | Markdown 正文 |
| `metrics_json` | 生成分析时使用的确定性指标快照 |

同一周期只保留最新一版，唯一键为 `(period_type, period_start_utc, period_end_utc)`。

### 8.4 `settings`

保存所有者时区、目标睡眠时长、目标入睡时间、同步频率展示值等非敏感设置。密钥不进 D1。

## 9. API 约定

### `GET /api/health`

公开健康检查，只返回服务状态和版本，不返回个人数据。

### `POST /api/login`

请求体 `{ "password": "..." }`。成功后设置 HttpOnly 签名 Cookie。

### `POST /api/logout`

清除登录 Cookie。

### `GET /api/dashboard?days=90`

需要登录。返回：

- `sessions`：最近 N 天 session，时间为 UTC ISO 字符串；
- `sync`：最近同步状态；
- `status`：激进版当前状态推测；
- `analyses`：日/周/月最新分析；
- `settings`：所有者时区、目标时长等。

统计和时间轴分组主要在前端按访问者时区完成；状态推测在服务端按所有者时区完成。

### `POST /api/ingest/sleep`

需要 `Authorization: Bearer <INGEST_TOKEN>`。请求体包含 session 数组、coverage、所有者时区和数据最新时间。Worker 校验字段后幂等 upsert，并记录 sync run。

### `POST /api/analyses/regenerate`

需要登录或 Ingest Token。手动触发日/周/月分析重新生成，主要用于部署后初始化和排障。正常情况下由 Worker 定时触发和数据同步后的检查自动生成。

## 10. 统计口径

### 10.1 睡眠日

统计中的“一晚”按访问者时区的**中午到次日中午**划分，避免跨午夜睡眠被拆成两天。时间轴仍按自然日展示，跨午夜片段会拆到两行。

### 10.2 实睡时长

```text
asleep = core + deep + rem + unspecified
```

在床时长为 session 结束减开始。效率优先使用数据源给出的 `sleep_efficiency`，缺失时用 `asleep / in_bed` 计算。

### 10.3 平均入睡/起床时间

使用环形平均，避免 23:50 和 00:10 被错误平均到中午。只统计每个睡眠日的主要睡眠片段；午睡计入总时长，但不主导平均入睡时间。

### 10.4 睡眠债

```text
sleep_debt = Σ max(0, target_minutes - asleep_minutes)
```

默认目标 8 小时。睡眠债是趋势参考，不是医学结论。

### 10.5 规律性

用主要入睡时间的环形标准差表示。标准差越小，作息越规律。页面同时展示原始入睡时间分布，避免只给一个抽象分数。

## 11. 激进版当前状态推测

状态推测不是实时传感器读数，而是基于最新数据的主动判断。算法按优先级执行：

1. **正在睡（高置信）**：最新 session 覆盖当前时间。
2. **刚醒（高置信）**：最新 session 在 45 分钟内结束。
3. **可能正在睡（中高置信）**：当前处于历史习惯睡眠窗口内，距上次醒来已超过 2 小时，且最近数据没有显示新的清醒活动。
4. **可能正在睡（中置信）**：当前处于习惯睡眠窗口内，数据同步已停滞超过 90 分钟，且上次醒来时间明显早于通常入睡时间。
5. **清醒（中高置信）**：最近 session 已结束超过 45 分钟，当前不在习惯睡眠窗口，或刚同步到新的非睡眠数据。
6. **数据不足**：没有 session，或数据停滞过久且无法用历史窗口判断。

习惯睡眠窗口由最近 30 天主要睡眠片段的入睡/起床环形平均推导。页面必须同时展示判断依据、置信度和数据更新时间，避免把推测伪装成事实。

## 12. AI 分析模块

### 12.1 生成节奏

- 每日：最近一个完整睡眠日；
- 每周：最近 7 个睡眠日；
- 每月：最近 30 个睡眠日；
- Worker Cron Trigger 定期检查是否需要生成；
- 数据同步后也可以检查缺失周期并补生成；
- 同一周期数据没有实质变化时不重复调用 AI。

### 12.2 生成方法

1. 服务端先计算确定性指标：平均时长、入睡/起床、效率、质量、阶段占比、规律性、睡眠债、异常日和数据覆盖；
2. 把指标 JSON 和分析要求交给 Workers AI；
3. 要求模型只引用给定指标，不编造日期和数值；
4. 输出结构固定为：结论、趋势、异常、建议、数据限制；
5. AI 调用失败时，用同一组指标生成规则摘要，页面功能不中断。

### 12.3 安全边界

- 不诊断失眠、睡眠呼吸暂停或其他疾病；
- 不建议药物或补充剂剂量；
- 出现持续异常时只建议结合自身感受，必要时咨询医生；
- 分析文本和指标快照一起保存，便于复核模型是否说错。

## 13. 部署与一键同步

### 13.1 Cloudflare 资源

- Worker：`sleep-dashboard`
- D1：`sleep-dashboard-db`，绑定名 `DB`
- Workers AI：绑定名 `AI`
- Secrets：
  - `DASHBOARD_PASSWORD`
  - `ACCESS_ALLOWED_EMAIL`（可选；启用 Cloudflare Access 时设置）
  - `INGEST_TOKEN`
  - `SESSION_SECRET`

`wrangler.jsonc` 保存非敏感配置。D1 绑定不写死个人账号的 database ID 时，Wrangler/Deploy Button 可以自动创建并绑定资源；如果已经创建了生产 D1，应把实际 ID 写回配置，避免重复创建。

### 13.2 一键部署

README 提供 Deploy to Cloudflare 按钮。点击后 Cloudflare 会：

1. 把仓库克隆到部署者的 GitHub；
2. 按 `wrangler.jsonc` 创建 D1 等资源；
3. 提示填写 Secrets；
4. 通过 Workers Builds 部署；
5. 后续推送生产分支时自动重新部署。

注意：Deploy Button 面向公开 GitHub/GitLab 仓库。如果仓库设为私有，按钮不能作为公开一键部署入口，应改用 Cloudflare Dashboard 导入私有仓库，或使用 GitHub Actions。

### 13.3 GitHub Actions 自动部署

仓库包含 `.github/workflows/deploy.yml`。推送到 `main` 后：

1. 安装依赖；
2. 运行测试；
3. 应用 D1 migrations；
4. 使用 Wrangler 部署 Worker。

需要在 GitHub Secrets 配置：

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

API Token 只授予部署 Worker 和 D1 所需的最小权限。不要把 Token 写进仓库。

### 13.4 数据同步任务

Muse 环境中设置每 30 分钟运行一次同步脚本。脚本需要的环境变量：

```bash
SLEEP_DASHBOARD_URL=https://<worker-domain>
SLEEP_DASHBOARD_INGEST_TOKEN=<secret>
SLEEP_OWNER_TIMEZONE=America/Vancouver
```

同步任务只在失败或数据长期停滞时通知所有者，成功时保持安静。

## 14. 本地开发

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
npm test
```

本地 `.dev.vars` 只用于开发，不能提交。测试数据使用合成 session，不使用真实健康数据。

部署前检查：

```bash
npm test
npx wrangler deploy --dry-run
```

生产部署：

```bash
npm run db:migrate:remote
npm run deploy
```

## 15. 安全与隐私清单

- [ ] GitHub 仓库不包含真实睡眠数据、密码、Token 或 Cloudflare Account ID 之外的敏感信息；
- [ ] 页面和读取 API 需要登录；
- [ ] 写入 API 使用独立高熵 Token；
- [ ] Cookie 使用 HttpOnly、Secure、SameSite=Lax，并有过期时间；
- [ ] 登录接口做基础限速或失败延迟；
- [ ] API 错误不泄露密钥和原始健康数据；
- [ ] AI 只接收聚合指标，不接收姓名、邮箱、地址等身份信息；
- [ ] 删除数据时同时删除 D1 中的 session、分析、同步记录和原始 JSON；
- [ ] 更换密码或 Token 后，旧登录态和旧同步脚本立即失效。

## 16. 后续 Agent 交接清单

接手开发时按顺序确认：

1. 读本文和 `README.md`；
2. 查看 `wrangler.jsonc`，确认 Worker、D1、AI 绑定；
3. 运行 `npm test`；
4. 用合成数据在本地验证登录、写入、看板 API 和状态推测；
5. 检查 D1 migrations 是否已应用到生产；
6. 检查最近一次 sync run，区分数据停滞和代码故障；
7. 部署后验证 `/api/health`、登录、看板数据和 AI 分析；
8. 不要在聊天、日志或 Git 中回显任何 Secret；
9. 改统计口径或状态算法时，同步更新本文和测试；
10. 改同步频率时，同时更新 Muse 定时任务和页面展示文案。

## 17. 待确认事项

以下事项不阻塞第一版，但后续应由所有者确认：

- GitHub 仓库放在个人账号还是组织下，公开还是私有；
- 是否绑定自定义域名；
- 是否长期保留 Cloudflare Access 与看板密码双层登录；
- Workers AI 模型和可接受成本；
- D1 中超过 90 天的数据保留多久；
- 是否把步数、心率、运动等指标加入状态推测和趋势分析。

## 18. 生产部署状态（2026-12-02）

- 生产地址：`https://sleep-dashboard.ohb.workers.dev`
- Worker：`sleep-dashboard`
- D1：`sleep-dashboard-db`（database_id 已写入 `wrangler.jsonc`）
- 访问控制：Cloudflare Access 已启用，只允许所有者邮箱通过一次性 PIN 登录；`/api/ingest/sleep` 与 `/api/health` 为 Bypass，写入仍需独立 Bearer Token。Access 登录后 Worker 识别 `ACCESS_ALLOWED_EMAIL`，不再要求看板密码；看板密码作为备用登录保留。
- AI 模型：`@cf/meta/llama-3.1-8b-instruct-fast`。原计划的 GLM 模型会先输出 reasoning 且容易耗尽 token 导致正文为空，已切换。分析生成每次最多处理一个周期，优先补齐缺失周期，避免单次请求超时。
- 数据同步：Muse 定时任务 `sleep-dashboard-sync` 每 30 分钟同步最近 90 天 Apple Health 睡眠数据，成功静默。
- GitHub：私有仓库 `acrostm/sleep-dashboard` 已创建，代码已推送到 `main`（Muse GitHub App 无建仓与 workflow 文件权限，仓库由所有者创建，`.github/workflows/deploy.yml` 需经所有者浏览器或手动添加）。配置 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID` 两个 Secrets 后，push 到 `main` 即自动部署。

## 19. 快捷指令事件推送（2026-12-02）

- 目的：Apple Health 睡眠明细同步有延迟（iPhone 离线即停滞），用 iOS 快捷指令自动化在就寝/起床事件发生时立刻推送状态信号，看板状态卡近实时更新；阶段明细仍由健康数据同步补齐。
- 接口：`POST /api/ingest/event`，Bearer 鉴权（独立 `EVENT_TOKEN`，与同步 `INGEST_TOKEN` 分开，可单独轮换）。请求体 `{"event":"bedtime_start"}` / `{"event":"wake_up"}`，另支持 `winding_down`、`sleep_focus_on/off`、`charging_on/off`、`test_ping`（测试用，不参与状态推测）。5 分钟内重复推送相同事件会自动去重。
- 存储：D1 `sleep_events` 表（migration `0002_sleep_events.sql`，Worker `ensureSchema` 也会建表）。
- 状态推测：`getLatestSleepEvent` 仅读取就寝/起床状态类事件（忽略 `charging_on/off` 与 `test_ping`，防止充电事件掩盖入睡状态）。最近事件为就寝类且 14 小时内、且其后无已结束的睡眠 session → 「准备入睡/可能正在睡」（置信度 0.78/0.88）；起床类事件 45 分钟内 → 「刚醒」，14 小时内 → 「清醒」（0.92），但若其后已有更新的睡眠或午睡 session，则以更新的睡眠 session 为准。事件信号即使在历史 session 为空时也能生效。
- 设置信息：看板页脚「快捷指令同步与事件推送设置」按钮，登录后经 `GET /api/event-setup` 显示接口地址与 Authorization 值（支持一键复制）；Token 不进聊天与 Git。
- Access：`/api/ingest/event` 需单独 Bypass 应用（写入仍需 Bearer Token）。
- iPhone 侧：快捷指令 → 自动化 → 睡眠（就寝开始 / 起床）触发，动作「获取 URL 内容」POST 到上述接口，关掉「运行前询问」。

## 20. 快捷指令 Health 数据同步（2026-12-02）

- 所有者澄清：快捷指令的用途是触发时把最新 Apple Health 睡眠数据同步到看板，而不是只发就寝/起床事件。第 19 节事件接口保留为可选补充。
- 接口：`POST /api/ingest/shortcut`，Bearer 鉴权复用 `EVENT_TOKEN`。请求体 JSON `{"sleep":"<开始ISO>|<结束ISO>|<阶段>\n..."}`（也接受纯文本行；无偏移的时间戳按 `ownerTimeZone` 解析）。阶段支持 Core/Deep/REM/Awake/In Bed/Asleep 及中文别名。若当次无睡眠样本或尚无实睡阶段，返回 `200` 并记录同步心跳，避免 iOS 自动化误报错。
- 样本去重与聚合（`src/shortcut.js`）：
  - 解析时去重完全相同的 `(startUtc, endUtc, stage)` 样本；
  - 将 `inBed` 与实睡/清醒样本分离，按 30 分钟间隔聚合 session，避免 `In Bed` 拉伸睡眠起止边界；
  - 同一 session 内使用扫描线按时间片合并多来源重叠样本（优先级 `awake > deep > rem > core > unspecified`），防止 Watch 分段与 iPhone/第三方 `Asleep` 重复叠加；
  - `inBedSec` 对重叠 `In Bed` 样本取并集时长，睡眠效率 `efficiency` 统一存为 `0–100` 百分比（migration `0003_fix_shortcut_efficiency.sql` 兼容修正早期 `0–1` 历史数据）。
- 跨次写入去重与保护（`src/index.js` `insertSessions`）：写入时先删除与新 session 时间重叠的旧记录，避免同一晚重复计数；开启 `preserveWider` 时，若库里已有明显更完整的同晚记录（避免快捷指令「最近 2 天」左侧截断覆盖完整整晚），则跳过覆写，并在同跨度更新时保留原有 `quality_score` 与 `source_timezone`。
- 同步记录写入 `sync_runs`（message=`shortcuts health sync`，source_latest_at=接收时刻），看板新鲜度随之更新。
- Access：`/api/ingest/shortcut` 需单独 Bypass 应用（写入仍需 Bearer Token）。
- iPhone 侧快捷指令：查找健康样本（类型=睡眠分析，开始日期在最近 2 天，按开始日期排序）→ 逐项重复，文本「开始日期|结束日期|值」（日期格式 ISO 8601）→ 合并文本（换行）→ 获取 URL 内容 POST 到接口，JSON 字段 `sleep` 为合并文本，请求头带 Authorization。自动化触发器按所有者习惯选（如打开某 App、充电、定时、专注模式关闭），关「运行前询问」。注意：读取健康数据要求设备已解锁，锁屏触发可能失败。
- 2026-12-02 所有者决定停用 Muse 每 30 分钟定时同步 cron `sleep-dashboard-sync`（定义保留、enabled=false，可随时恢复）；此后数据更新依赖快捷指令触发，历史 90 天数据已在 D1 中。

## 21. 微 3D 夜间卧室与 Apple Liquid Glass 双层看板（2026-12-02）

- 首页（`#status-stage`）：极简空间布局，由 Three.js（`public/vendor/three.module.min.js` + `public/spatial.js`）渲染的微 3D 卧室占据页面主体：
  - **角色状态微动效**：当推测处于睡眠（`asleep` / `likely_asleep`）时，小人盖被躺在床上呼吸起伏并飘出 `Z` 字微光，每隔数秒在 4 种睡姿（仰睡、左侧蜷缩、右侧卧、舒展大字）间平滑随机切换；清醒/刚醒时，被子折叠收起，小人在窗边、地毯伸展、床头柜、绿植旁与床沿 5 个站位间自然随机走动并做休闲动作（点击卧室画布也可触发切换）。
  - **当地时区窗外昼夜**：窗外天空渐变、太阳/月亮弧线、星空、云朵与穿窗光束严格按所有者当地时区（`ownerTimeZone`）实时映射白天与黑夜。
  - **首页精简信息**：左上角悬浮极简状态标题、置信度与可展开推断依据胶囊；右上角悬浮单枚 **Apple Sleep Score 圆环**；底部放置一条轻盈淡雅的可拖动近时段睡眠时间轴（`6h/12h/24h/48h`，拖拽时联动 3D 卧室实时预览该时刻昼夜与睡/醒状态）和一行最近同步时间。无显式「进入看板」大按钮，点击评分圆环、状态抬头或时间轴即可进入详细看板。
- 详情看板（`#details-view` / `#details`）：收纳全部深度数据可视化——顶部展示最新睡眠三联摘要卡（Sleep Score 四维拆解、当日睡眠与阶段条、24h Sleep Circle 节律圆环），下方包含 6 维核心算法矩阵、以图表和对比卡为主的交互式 AI 趋势洞察工作台及 7 组深度科学图表。
- 访问方式：已移除页面密码登录（`#login-view`、`/api/login`、`/api/logout`），打开即直达主页；写入接口（`/api/ingest/*`）仍保留 Bearer Token 鉴权，若启用 Cloudflare Access 仍可在边缘层校验 `Cf-Access-Authenticated-User-Email`。

## 22. 外部大模型（Muse）分析接口与 Workers AI 零费用默认策略（2026-12-02）

- **Workers AI 默认关闭**：`wrangler.jsonc` 默认配置 `ENABLE_WORKERS_AI="false"`，`src/analysis.js` 仅在无外部模型写入且明确开启时才调用 Workers AI；默认使用纯本地 `deterministic-fallback`（0 费用）。
- **Muse 读取上下文**：`GET /api/ingest/muse/context`（Bearer 鉴权复用 `EVENT_TOKEN` / `INGEST_TOKEN`），返回服务端确定性计算的 `deterministicStatus`、`timingSignals`、`healthSignals`（实时心率/HRV/静息心率/步数/血氧/呼吸频率/锻炼 + 近 14 天汇总）、最近 14 天睡眠摘要 `recentDays`、`recentEvents`、`sync` 及 `daily / weekly / monthly` 周期指标与基线对比。
- **全量健康数据写入与先查重后写入优化**：`POST /api/ingest/health`（Bearer 鉴权，亦可在 `POST /api/ingest/shortcut` 请求体中附带 `health` 字段），支持 JSON 数组或 `类型|开始ISO|结束ISO|数值|单位` 文本行，自动归一化中英文指标名（兼容快捷指令末尾带 `ms` / `%` / `°C` 等单位字符的数值文本），按 `(metric_type, start_utc, end_utc)` 去重写入 D1 `health_samples` 表（migration `0004_health_samples.sql`）。`upsertHealthSamples`（`src/db.js`）与 `insertSessions`（开启 `preserveWider` 时）均先读取受 `start_utc` 上下界约束的索引窗口内已有记录比对（避免全表历史扫描）：数值/阶段完全未变化的样本直接跳过写入（返回 `healthSkipped` / `skipped`），仅针对新增、数值更新及因切换快捷指令 `Group by` 粒度产生的重叠旧样本执行增量写入或清理，显著减少 Cloudflare D1 每日 `rows_written` 与 `rows_read` 消耗；无睡眠变化时跳过多余 `ensureAnalyses` 重扫。
- **Muse 写回研判与洞察**：`POST /api/ingest/muse/publish`（Bearer 鉴权），支持同时写回：
  - `statusAssessment`：当前在睡状态与睡眠概率（`0–100%`）、置信度、依据与有效期（默认 90 分钟、`just_woke` 默认 45 分钟，上限 240 分钟）；写回时自动记录 `basedOnSessionEndUtc`、`basedOnEventAt`、`basedOnStepsToday` 水印（若传 `contextWatermark` 且发布瞬间库里已有更新睡眠/事件，则拒收过时状态覆盖，避免思考期间竞态）。只要新同步的睡眠 session 发生变化（即便其生物醒来时刻 `endUtc` 早于 Muse 研判时刻）、有新快捷指令事件、或研判为睡觉后新同步了 `>=30` 步步行记录，旧状态研判立即自动失效，防止延迟同步导致旧「可能正在睡」残留。
  - `analyses`：`daily / weekly / monthly` 结构化 Markdown（支持任意 `## 标题` 自动分 Tab 与 `**加粗**` 排版），写入 D1 `analyses` 表并在详情看板「AI 趋势洞察图谱」立即展示（已移除旧版「↻ 更新洞察」按钮与 `/api/analyses/regenerate`）。
- **配套 Skill**：仓库内提供 [`skills/sleep-muse-analyst/SKILL.md`](../skills/sleep-muse-analyst/SKILL.md)，已内置 `https://sleep.jiachz.com`（无 Access、无密码）。
- **详情看板全量生理与活动可视化（`#section-biometrics`）**：`/api/dashboard` 合并单次 `getSessions` 查询并以 `start_utc` 下界索引查询近 30 天 `health_samples` 返回 `health`（实时体征、48h 连续心率与逐小时活动序列、30 日每日体征、心血管夜间降幅 `cardioDipPct` 与生理就绪指数 `readinessIndex`）；前端 5 分钟自动刷新仅在页面可见（`visibilityState === "visible"`）时触发，避免后台标签页空耗 D1 `rows_read`；详情看板新增 6 维生理算法矩阵（含步数—睡眠 Pearson 相关系数）与 5 组可视化图表（近 48h 心率曲线+睡眠叠加带、近 48h 逐小时步数与活动能量、多日心率波动区间+静息心率、步数×睡眠双轴对照、HRV/呼吸率/血氧生理仪表）。


