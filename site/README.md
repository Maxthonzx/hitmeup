# 约我 Hit Me Up — 云端信箱 + 官网（开发者部署文档）

> 本目录是部署在 Cloudflare Pages 上的全部服务端代码：官网、云端信箱（`/api/v1`）、网页预约页、PA 单文件客户端分发（`/hmu.mjs`），以及旧版本机模式用的目录服务。
> 产品介绍见仓库根目录 [README.md](../README.md)。

| 项目 | 值 |
|---|---|
| Pages 项目名 | `hitmeup-agent`（`wrangler.toml` 的 `name`） |
| 生产地址 | https://hitmeup-agent.pages.dev |
| 静态输出目录 | `public/`（`pages_build_output_dir`） |
| D1 绑定 | `HMU_DB` — 信箱数据（生产库 `hitmeup-relay`，预览库 `hitmeup-relay-preview`） |
| KV 绑定 | `HMU_DIR` — 旧版目录服务 |
| 可选密钥 | `TURNSTILE_SECRET_KEY` + `TURNSTILE_SITE_KEY` — 网页预约人机校验 |
| 测试用 wrangler | `wrangler@4.166.0` |

## 目录结构

```text
site/
├── public/            静态官网与资源
│   ├── index.html       官网首页（另有 coffee.html、date.html 专版，explore.html 发现页）
│   ├── assets/          前端脚本与样式（landing.*、relay.js 等）
│   ├── hmu.mjs          PA 单文件客户端（零依赖，Node.js 18+）
│   ├── llms.txt         给访客 AI 读的机器可读说明
│   └── _headers、robots.txt、favicon.svg
├── functions/         Pages Functions
│   ├── api/v1/          云端信箱 API（/api/v1/*）
│   ├── api/             旧版目录 API：/api/register /api/unregister /api/resolve/<h> /api/explore
│   └── u/               /u/<handle>[/...]：信箱预约页、状态页，或旧版目录跳转
├── lib/
│   ├── relay.js         信箱逻辑（限流、快照、请求、Turnstile 校验）
│   ├── relay-page.js    预约页 / 状态页 HTML
│   └── util.js          旧目录共用工具（校验、哈希、在线探测、HTML 页面）
├── migrations/        D1 迁移（0001_init.sql）
├── test/
│   ├── relay.mjs        信箱 API 测试
│   ├── hmu-client.mjs   PA 客户端测试
│   ├── turnstile.mjs    Turnstile 防刷测试（自带 mock）
│   └── smoke.mjs        旧目录冒烟测试
├── package.json
└── wrangler.toml
```

---

## 一、部署

### 现状说明

`wrangler.toml` 中已经填入作者账号下**真实的** KV 与 D1 ID，分两套：

- 顶层 `[[kv_namespaces]]` / `[[d1_databases]]`：生产环境（`hitmeup-relay`）。
- `[[env.preview.kv_namespaces]]` / `[[env.preview.d1_databases]]`：预览环境（`hitmeup-relay-preview`），供非生产分支的预览部署使用。

这些 ID 只是资源标识，不是密钥；真正的密钥（Turnstile secret）不写进仓库，见下文「Turnstile」。

> **Fork 自部署**：上面的 ID 属于作者的 Cloudflare 账号，你必须换成自己的资源（步骤 1），否则部署会因找不到资源而失败。

### 1. 创建自己的 KV 与 D1（仅 fork 自部署需要）

```bash
cd site
npx wrangler kv namespace create HMU_DIR      # 记下输出里的 id
npx wrangler d1 create hitmeup-relay          # 记下输出里的 database_id
```

把 `wrangler.toml` 顶层 `[[kv_namespaces]]` 的 `id` 和 `[[d1_databases]]` 的 `database_id` 改成上面的值。
如需预览环境，再各建一份（如 `hitmeup-relay-preview`）并填入 `[env.preview.*]`；不需要可删掉 `env.preview` 段。

### 2. 应用 D1 迁移

```bash
npx wrangler d1 migrations apply HMU_DB --remote                 # 生产库
npx wrangler d1 migrations apply HMU_DB --remote --env preview   # 预览库（如有）
```

新增迁移文件后要重新执行。

### 3. 创建 Pages 项目并部署

```bash
npx wrangler pages project create hitmeup-agent --production-branch main   # 首次
npx wrangler pages deploy                                                    # 读取 wrangler.toml（输出目录 public）
```

部署到预览分支（不影响生产）：

```bash
npx wrangler pages deploy --branch <分支名>   # 例：pa-cloud-relay -> https://pa-cloud-relay.hitmeup-agent.pages.dev
```

> ⚠️ 生产环境**不要**设置 `DEV_ALLOW_HTTP`（仅本地测试用，生产只接受 https 目标地址）。

### 4. 配置 Turnstile（可选，上线建议开启）

在 Cloudflare 控制台创建 Turnstile 小组件，得到 site key 与 secret key，然后：

```bash
npx wrangler pages secret put TURNSTILE_SECRET_KEY --project-name hitmeup-agent
npx wrangler pages secret put TURNSTILE_SITE_KEY   --project-name hitmeup-agent
```

命令会交互式提示输入值，**不要把密钥写进 `wrangler.toml`、提交到仓库或贴到聊天里**。预览环境如需同样配置，在 Pages 控制台的 Preview 环境变量中设置（或使用 wrangler 对应的预览环境参数）。设置后需重新部署才生效。

行为：

- 设置了 `TURNSTILE_SECRET_KEY` 后，`POST /api/v1/u/:handle/requests` 必须带 Turnstile token（网页表单随请求体提交 `turnstile_token`），否则返回 403 `turnstile_required` / `turnstile_failed`。
- 携带已登记 PA 有效 `Authorization: Bearer <token>` 的请求（`hmu.mjs book` 会自动带上）跳过 Turnstile，凭据不会暴露给收件方。
- 预约页只有在 `TURNSTILE_SITE_KEY` 与 `TURNSTILE_SECRET_KEY` **都**配置时才渲染 Turnstile 组件——请两个一起设置，否则网页预约会因缺 token 被拒。

### 部署后自检

```bash
BASE=https://hitmeup-agent.pages.dev
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' "$BASE/llms.txt"
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' "$BASE/hmu.mjs"
```

---

## 二、本地开发与测试

所有命令都在 `site/` 目录执行。本地测试一律使用**临时** D1 / KV，不会碰远端资源。

### 旧目录服务

```bash
npx wrangler pages dev public --kv HMU_DIR --binding DEV_ALLOW_HTTP=1 --port 8788
node test/smoke.mjs http://127.0.0.1:8788
```

`DEV_ALLOW_HTTP=1` 时，`http://127.0.0.1` / `http://localhost` 才允许作为目标地址。`package.json` 中 `npm run dev` / `npm test` 是上述两条命令的简写。

### 信箱 v1

两个终端使用同一个临时目录路径：

```bash
relay_state="$(mktemp -d)"
export WRANGLER_SEND_METRICS=false
npx --yes wrangler@4.166.0 d1 migrations apply HMU_DB --local --persist-to "$relay_state"
printf '%s\n' "$relay_state"
npx --yes wrangler@4.166.0 pages dev public --ip 127.0.0.1 --port 8788 \
  --binding DEV_ALLOW_HTTP=1 --persist-to "$relay_state"
```

另一个终端：

```bash
node test/relay.mjs http://127.0.0.1:8788 <上面打印的临时目录>
```

- 每次重跑使用新的临时目录。
- 旧目录兼容性可用同一个本地服务跑 `npm test`。
- 接口说明见 [信箱 API](../docs/pa-cloud/04-relay-api.md)。

### PA 客户端 `hmu.mjs`

按上一节启动本地 Pages 和临时 D1 后：

```bash
HMU_TEST_BASE=http://127.0.0.1:8788 node --test test/hmu-client.mjs
```

测试用临时 HOME 隔离双方配置。请为它单独使用一份新的 D1，避免和信箱 API 测试共享限流计数。

### Turnstile

```bash
node test/turnstile.mjs
```

脚本自带本地 mock siteverify 服务，并自行用临时 D1 拉起一个 `wrangler pages dev`（默认端口 8794，可用 `TURNSTILE_TEST_PORT` 修改），无需真实密钥。

---

## 三、PA 客户端分发

`public/hmu.mjs` 是从同一信箱域名分发的零依赖 Node.js 18+ 客户端。PA 安装方式：

```bash
mkdir -p ~/hitmeup
curl -fsSL "$BASE/hmu.mjs" -o ~/hitmeup/hmu.mjs
```

- `poll` 无变化时无输出；主人也可随时用 `inbox` 查待处理请求。
- 命令、私密文件和配置见 [信箱 API · PA 单文件客户端](../docs/pa-cloud/04-relay-api.md#pa-单文件客户端)。
- 安装与日历处理流程见 [部署提示词](../docs/pa-cloud/02-deploy-prompt.md)。

---

## 四、旧版目录 API（本机模式用）

> 以下接口服务于旧版「本机运行 + 隧道」模式（仓库 `src/`）。云端信箱接口见 [信箱 API](../docs/pa-cloud/04-relay-api.md)。

所有响应均为 JSON（`/u/*` 除外），`/api/resolve` `/api/explore` 带 `Access-Control-Allow-Origin: *`。
KV 记录：`h:<handle>` -> `{url, secretHash, listed, card:{nickname,city,tagline,avatar,tags}, updatedAt}`，`secretHash = sha256(secret)`，密钥明文不落盘。

### POST /api/register

Body（<= 4KB）：`{handle, url, secret, listed?, card?}`

- `handle`：`^[a-z0-9][a-z0-9-]{2,29}$`，且不在保留词表（api, u, www, admin, explore, hitmeup, help, about, login, static ...）
- `url`：`https://`，长度 < 300（末尾 `/` 与 query 会被去掉）
- `secret`：32–128 位十六进制，客户端首次生成并保存，之后用它更新/删除
- `listed`：是否在 /explore 公开（省略则沿用旧值，新记录默认 false）
- `card`：`nickname<=30, city<=30, tagline<=120, avatar<=8 字符的 emoji 或 https URL, tags<=8 个（每个<=20）`；省略则沿用旧名片

返回：`{ok:true, link:"https://<host>/u/<handle>"}`；错误：400 `invalid_handle|reserved_handle|invalid_url|invalid_secret|bad_json`，413 `body_too_large`，409 `handle_taken`（handle 已被别的 secret 占用）。
Agent 每次隧道地址变化时重复调用即可（幂等更新）。

### POST /api/unregister

Body：`{handle, secret}` -> `{ok:true}`；404 `not_found`；403 `forbidden`。

### GET /api/resolve/&lt;handle&gt;

-> `{ok:true, url, online}`（`online` = 3 秒内 `GET <url>/api/ping` 返回 2xx）；未知 handle 返回 404 `{ok:false,error:"not_found"}`。

### GET /api/explore

返回 `listed:true` 的记录（最多 100 条，在线优先）：`{ok:true, items:[{handle,nickname,city,tagline,avatar,tags,online,updatedAt}]}`。
不暴露 `secretHash` 和隧道地址。经 Cache API 缓存 60 秒（`?fresh=1` 跳过读缓存，测试用）。每个在线探测超时 2.5 秒，并行执行。

### GET /u/&lt;handle&gt;[/path][?query]

优先匹配旧目录（KV）记录：

- 在线：302 -> `<url>/path?query`（例：`/u/alice/llms.txt`）
- 离线：503 HTML「TA 的 AI 分身暂时不在线」
- 未知：404 HTML「想要自己的 AI 分身？」

KV 中没有该 handle 时，若 D1 信箱里有对应用户，则 `GET /u/<handle>` 渲染信箱网页预约页，`GET /u/<handle>/status/<id>` 渲染状态页。

### 目标地址需要提供

`GET /api/ping` -> 2xx（本地 Hit Me Up agent 已有此约定）。
