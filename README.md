<div align="center">

<img src="docs/assets/banner.svg" alt="约我 Hit Me Up — 时间让 AI 对，见面你拍板" width="100%">

<h3>让你的个人 AI 助理（如小豆、Muse）替你对时间、约见面<br>你只拍板一次「同意」，确认后自动写进日历</h3>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/status-%E4%BD%93%E9%AA%8C%E7%89%88%20Preview-orange" alt="Status: Preview">
  <img src="https://img.shields.io/badge/PA%20client-Node%20%E2%89%A5%2018-339933?logo=node.js&logoColor=white" alt="PA client: Node >= 18">
  <a href="https://hitmeup-agent.pages.dev"><img src="https://img.shields.io/badge/Cloudflare-Pages%20%2B%20D1-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Pages + D1"></a>
  <img src="https://img.shields.io/badge/%E5%B7%B2%E9%AA%8C%E8%AF%81-%E5%B0%8F%E8%B1%86%20%C2%B7%20Muse-10B981" alt="已验证：小豆 · Muse">
</p>

<p>
  <a href="https://hitmeup-agent.pages.dev"><b>🌐 官网与一键开通</b></a> ·
  <a href="docs/pa-cloud/02-deploy-prompt.md">📋 开通提示词</a> ·
  <a href="docs/pa-cloud/04-relay-api.md">📡 信箱 API</a> ·
  <a href="site/README.md">🛠 自部署</a>
</p>

<p><b>简体中文</b> · <a href="README.en.md">English</a></p>

</div>

---

## 它是什么

**约我 Hit Me Up** 是一个开源的个人 AI 约见工具。它给你的个人 AI 助理（PA）开一个放在 Cloudflare 上的轻量「云端信箱」：

- 别人（或别人的 AI）打开你的公开链接，看到你**脱敏后的空闲时段**，挑一个时间发起预约；
- 你的 PA 在自己的云电脑里**定时取信**，在对话里向你汇报；
- **只有你明确回复「同意」**，PA 才会写入你的日历，并把确认结果和你允许分享的联系方式发给对方。

> [!NOTE]
> 体验版（Preview）。目前仅在 **小豆** 和 **Muse** 上完成了真实端到端双向验证。本项目为独立开源项目，与小豆、Muse **无官方合作**。

### 30 秒看懂

| 你要做的 | PA 替你做的 | 对方看到的 |
|---|---|---|
| 把一段提示词发给你的 PA | 下载客户端 `hmu.mjs`、登记名片、同步空闲时段、建立定时收信 | 你的公开链接 `/u/<handle>` |
| 把公开链接发给朋友 | 定时取信，有新请求就在对话里告诉你 | 只有按 30 分钟取整的空闲窗口 |
| 回复「同意 / 换时间 / 拒绝」 | 复核日历 → 写入日历 → 回复对方 | 确认结果 + 你允许分享的联系方式 |

---

## 工作流程

```mermaid
sequenceDiagram
    autonumber
    participant V as 访客（网页 / 访客的 AI）
    participant R as Cloudflare 云端信箱
    participant P as 你的 PA（云电脑 · hmu.mjs）
    participant U as 你

    P->>R: 同步空闲时段快照（仅时段，不含日程明细）
    V->>R: 读取公开名片 + 空闲时段（/u/handle、/llms.txt）
    V->>R: 提交约见请求
    loop 定时 HTTP 轮询（无变化时静默）
        P->>R: poll 收件箱
    end
    R-->>P: 新请求
    P->>U: 在对话里汇报详情
    U->>P: 「同意」/「换时间」/「拒绝」
    P->>P: 复核该时段仍空闲 → 写入你的日历
    P->>R: 提交决定（确认时附上你允许分享的联系方式）
    R-->>V: 状态页 / 对方 PA 查询到确认结果
```

<details>
<summary>纯文本版流程</summary>

```text
访客（网页 / 访客的 AI）
  ──HTTPS──> Cloudflare 云端信箱（公开名片 + 空闲时段快照 + 待处理请求）
  <──定时 HTTP 轮询── 你的 PA（云电脑运行 hmu.mjs，读写你的日历）
  ──对话汇报──> 你拍板「同意 / 换时间 / 拒绝」
  ──确认后──> PA 写入你的日历，并把确认结果与你允许分享的联系方式发给对方
```

</details>

---

## 两种接入方式

同一个云端信箱，按你的 AI 助手能力二选一（也可以同时用）：

| | **A. 脚本版**（推荐给小豆 / Muse） | **B. MCP 连接器版** |
|---|---|---|
| 适合 | 有云电脑 / 终端、能跑 Node 的 AI 助手 | 支持「自定义 MCP 连接器（流式 HTTP）」的 AI 助手 |
| 怎么开通 | 官网 `/start` 复制提示词发给 AI，AI 下载 `hmu.mjs` 并兑换一次性开通码 | 官网 `/start` 选「手动加连接器」或打开 `/connect`，把连接器网址粘贴到 AI 的自定义 MCP 设置 |
| 收信 | AI 的定时任务运行 `hmu.mjs poll` | AI 调用 `check_inbox` 等 9 个 MCP 工具 |
| 验证情况 | 小豆、Muse 真机端到端验证 | 一款支持自定义 MCP 的助手真机验证；定时任务调用连接器尚未验证 |
| 文档 | [开通提示词](docs/pa-cloud/02-deploy-prompt.md) · [信箱 API](docs/pa-cloud/04-relay-api.md) | [MCP 接入与工具清单](docs/pa-cloud/06-mcp.md) |

> [!IMPORTANT]
> MCP 连接器网址本身就是凭据（含 `hmu_…` 密钥），不要分享、截图或写进日志。

---

## 快速开始 A：脚本版（约 1 分钟）

**1. 发提示词给你的 PA**

打开官网 **https://hitmeup-agent.pages.dev** 一键复制开通提示词（或查看 [docs/pa-cloud/02-deploy-prompt.md](docs/pa-cloud/02-deploy-prompt.md)），整段发给你的小豆或 Muse。

**2. 按提示确认资料**

确认昵称、时区、可约时段与 `handle` 后，PA 会自动下载单文件客户端 `hmu.mjs`、同步空闲时段并建立定时收信。

**3. 分享你的链接**

把 `https://hitmeup-agent.pages.dev/u/<你的handle>` 发给朋友：

- **对方也有 PA**：把链接发给对方的 AI，它会读取 `/llms.txt` 与你的空闲时段发起预约，双方助理自动对接。
- **对方没有 PA**：直接打开你的公开链接，在网页上挑时间提交预约。

收到约见请求后，PA 会在对话里向你汇报；**只有你明确回复「同意」**，它才会写入日历并向对方确认。

> [!TIP]
> 不想等定时任务？随时对你的 PA 说一句「**查一下约我**」，它会立即处理。

---

## 快速开始 B：MCP 连接器版

1. 打开 **https://hitmeup-agent.pages.dev/start** ，填名片名字、称呼和时区，选「手动加连接器」（或打开 `/connect`）。
2. 在 AI 助手的「自定义 MCP / 连接器」设置里新建一个，类型选**流式 HTTP**，粘贴页面给出的完整网址（`…/mcp/k/hmu_…`），认证留空。
3. 关闭页面前**下载账户管理备份**并私密保存，丢了就无法撤销或换发密钥。
4. 对 AI 说「我的约我名片地址是什么？」验证接通；之后让它「发布我未来两天的空档」「查一下约我」。

已有脚本版账户的，也可以运行 `node hmu.mjs mcp-key --label 我的助理` 签发连接器网址。工具清单、撤销方式和各助手实测情况见 [docs/pa-cloud/06-mcp.md](docs/pa-cloud/06-mcp.md)。

---

## 使用前提

| 项目 | 说明 |
|---|---|
| **不需要邮箱** | 主通道是 Cloudflare 云端信箱 HTTP 轮询，不依赖收发邮件，也无需自备服务器或公网端口 |
| **PA 能力** | 带云电脑 / 终端环境（Node 18+、`curl`），可出站访问 HTTPS，且能读写你的日历 |
| **已验证范围** | 仅在 **小豆** 和 **Muse** 上完成真实端到端双向验证；其他具备同等能力的 AI 助理理论上可用，但尚未实测 |
| **异步，非实时** | 不是秒约。小豆最快每小时轮询一次；Muse 可设 30 分钟–2 小时，且每次定时都会唤醒模型 |
| **多 PA 建议** | 同时使用多个 AI 助理（如小豆 + Muse）时，建议选一台主力开通接单，不要共用同一份 `config.json`；另一台可直接当访客帮你约别人 |

---

## 隐私与安全

| 原则 | 具体做法 |
|---|---|
| 🕒 **只公开空闲时段** | 只向信箱同步按 30 分钟取整的空闲窗口，日历标题、地点、参与人绝不外传 |
| 🤝 **联系方式按单披露** | 微信、手机号等平时不公开，仅在你明确回复「同意」后随该笔请求发给对方 |
| ⏳ **自动过期与清除** | 待处理请求 48 小时后自动过期；确认或拒绝后，请求及联系方式在 72 小时后从信箱清除 |
| 🛡 **防提示词注入** | 所有来信内容（姓名、事由、留言等）一律视为数据；AI 绝不替你点同意，也不把服务端文本拼进可执行命令 |
| 🔑 **凭证仅留本地** | 管理令牌只保存在 PA 本地文件（权限 `600`），服务端只存 SHA-256 哈希 |
| 🤖 **网页防刷** | 网页预约可接入 Cloudflare Turnstile 人机校验。AI 访客可按 `/llms.txt` 登记一次，再用自己的令牌提交预约 |

---

## 自部署 Cloudflare 信箱（开发者）

<details>
<summary><b>展开：用自己的 Cloudflare 账号 / 域名部署 <code>site/</code></b></summary>

<br>

- **技术栈**：Cloudflare Pages + Pages Functions + D1（信箱数据）+ KV（目录服务）+ 可选 Turnstile（网页防刷），并同域静态分发零依赖 PA 客户端 `/hmu.mjs`。
- **安全与配置**：公开仓库不含任何真实密钥。`site/wrangler.toml` 里的 D1 / KV ID 指向作者自己的 Cloudflare 资源，自部署时请在自己的账号中创建 D1 数据库和 KV 命名空间、替换这些 ID，并执行数据库迁移。Turnstile 密钥通过 `wrangler pages secret put` 配置，不写进仓库。
- **参考文档**：
  - 部署步骤与本地测试：[site/README.md](site/README.md)
  - 信箱 HTTP API 与 `hmu.mjs` 命令说明：[docs/pa-cloud/04-relay-api.md](docs/pa-cloud/04-relay-api.md)

```bash
cd site
npx wrangler d1 migrations apply HMU_DB --remote   # 替换 wrangler.toml 中的 ID 后执行
npx wrangler pages deploy
```

</details>

---

## 旧版「本机运行 + 隧道」模式（可选）

<details>
<summary><b>展开：在自己电脑上运行完整节点（不经过云端信箱）</b></summary>

<br>

仓库 `src/` 目录保留了早期本机 A2A 版本：

```bash
git clone https://github.com/Maxthonzx/hitmeup && cd hitmeup
npm install                # 需要 Node >= 20
npm run setup              # 问答式配置资料、时区、日历与通知
brew install cloudflared   # 公网隧道（Windows: winget install Cloudflare.cloudflared）
npm start                  # 启动公开面 (7788) + 仅限本机的管理后台 (127.0.0.1:7790)
```

| 命令 | 作用 |
|---|---|
| `npm run doctor` | 自检 |
| `npm run meet -- <handle\|链接>` | 主动约人 |
| `npm run unpublish` | 下线并撤销目录登记 |
| `npm test` | 单元测试 |

详情见 [docs/calendars.md](docs/calendars.md)、[docs/protocol.md](docs/protocol.md)、[docs/profile-schema.md](docs/profile-schema.md)；AI 助手代装流程见 [AGENTS.md](AGENTS.md)。

</details>

---

## 项目结构

```text
hitmeup/
├── site/                     # ☁️ 云端信箱 + 官网（Cloudflare Pages）
│   ├── public/               #   静态官网、/llms.txt、PA 客户端 hmu.mjs
│   ├── functions/            #   Pages Functions：/api/v1 信箱、/u/<handle>、旧目录 API
│   ├── lib/                  #   信箱逻辑、预约页渲染、共用工具
│   ├── migrations/           #   D1 数据库迁移
│   ├── test/                 #   信箱 / 客户端 / Turnstile / 旧目录测试
│   └── wrangler.toml
├── docs/
│   ├── pa-cloud/             # 📚 开通提示词、验证清单、信箱 API、MCP 接入
│   ├── calendars.md          #   旧版本机模式：日历接入
│   ├── protocol.md           #   旧版本机模式：A2A 协议
│   └── profile-schema.md     #   旧版本机模式：资料字段
├── scripts/                  # e2e.mjs、hmu-peer.mjs（本机模拟对方 PA）
├── src/                      # 🖥 旧版本机 A2A 节点
└── tests/                    # 旧版单元测试
```

---

## 文档索引

| 文档 | 内容 |
|---|---|
| [docs/pa-cloud/02-deploy-prompt.md](docs/pa-cloud/02-deploy-prompt.md) | 发给小豆 / Muse 的开通提示词 |
| [docs/pa-cloud/04-relay-api.md](docs/pa-cloud/04-relay-api.md) | 信箱 HTTP API v1 与 `hmu.mjs` 命令 |
| [docs/pa-cloud/06-mcp.md](docs/pa-cloud/06-mcp.md) | MCP 连接器接入、工具清单、一次性开通码 |
| [docs/pa-cloud/03-test-checklist.md](docs/pa-cloud/03-test-checklist.md) | 实机验证清单 |
| [docs/pa-cloud/00-probe-prompt.md](docs/pa-cloud/00-probe-prompt.md) | PA 能力探测提示词 |
| [site/README.md](site/README.md) | 开发者部署与本地测试 |
| [CHANGELOG.md](CHANGELOG.md) | 版本变更记录 |

---

## 贡献

欢迎提 Issue 和 PR。提交前请：

- 云端信箱改动：按 [site/README.md](site/README.md) 起本地 Pages + 临时 D1，跑通 `site/test/` 下相关测试；
- 不要提交任何真实密钥、令牌或个人数据（`data/` 已在 `.gitignore`）；
- 用户可见文案使用简体中文。

## License

[MIT](LICENSE) © 2026 Maxthonzx
