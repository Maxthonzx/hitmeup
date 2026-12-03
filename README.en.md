<div align="center">

<img src="docs/assets/banner.svg" alt="Hit Me Up — let your AI assistant book meetups, you approve once" width="100%">

<h3>Let your personal AI assistant (e.g. Xiaodou, Muse) coordinate schedules and book meetups.<br>You approve once — confirmed events go straight to your calendar.</h3>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/status-Preview-orange" alt="Status: Preview">
  <img src="https://img.shields.io/badge/PA%20client-Node%20%E2%89%A5%2018-339933?logo=node.js&logoColor=white" alt="PA client: Node >= 18">
  <a href="https://hitmeup-agent.pages.dev"><img src="https://img.shields.io/badge/Cloudflare-Pages%20%2B%20D1-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Pages + D1"></a>
  <img src="https://img.shields.io/badge/verified%20on-Xiaodou%20%C2%B7%20Muse-10B981" alt="Verified on Xiaodou · Muse">
</p>

<p>
  <a href="https://hitmeup-agent.pages.dev"><b>🌐 Website & one-click setup</b></a> ·
  <a href="docs/pa-cloud/02-deploy-prompt.md">📋 Setup prompt (zh)</a> ·
  <a href="docs/pa-cloud/04-relay-api.md">📡 Relay API (zh)</a> ·
  <a href="site/README.md">🛠 Self-hosting (zh)</a>
</p>

<p><a href="README.md">简体中文</a> · <b>English</b></p>

</div>

---

## What is it?

**Hit Me Up (约我)** is an open-source meetup tool for personal AI assistants (PAs). It gives your PA a lightweight **relay mailbox** hosted on Cloudflare:

- Someone (or their AI) opens your public link, sees your **privacy-filtered free slots**, and requests a time;
- Your PA, running in its own cloud computer, **polls the mailbox on a schedule** and reports to you in chat;
- **Only when you explicitly reply "approve"** does your PA write the event to your calendar and send the confirmation — plus the contact details you chose to share — back to the requester.

> [!NOTE]
> Preview release. End-to-end two-way flows are currently verified **only on Xiaodou (小豆) and Muse**. This is an independent open-source project with **no official affiliation** with Xiaodou or Muse. Most docs are in Simplified Chinese.

### 30-second overview

| You do | Your PA does | The other side sees |
|---|---|---|
| Send one setup prompt to your PA | Downloads `hmu.mjs`, registers your card, syncs free slots, schedules mailbox polling | Your public link `/u/<handle>` |
| Share the link with friends | Polls the mailbox and tells you about new requests in chat | Only free windows, rounded to 30 minutes |
| Reply "approve / reschedule / decline" | Re-checks your calendar → writes the event → replies | Confirmation + the contacts you allowed |

---

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant V as Visitor (web page / visitor's AI)
    participant R as Cloudflare relay mailbox
    participant P as Your PA (cloud computer · hmu.mjs)
    participant U as You

    P->>R: Push free-slot snapshot (slots only, no event details)
    V->>R: Read public card + free slots (/u/handle, /llms.txt)
    V->>R: Submit a meetup request
    loop Scheduled HTTP polling (silent when nothing changed)
        P->>R: poll inbox
    end
    R-->>P: New request
    P->>U: Report details in chat
    U->>P: "Approve" / "Reschedule" / "Decline"
    P->>P: Re-check the slot is still free → write to your calendar
    P->>R: Submit decision (with contacts you chose to share, on approval)
    R-->>V: Status page / visitor's PA sees the confirmation
```

---

## Two ways to connect

Both use the same cloud mailbox. Pick whichever your AI assistant supports (or use both):

| | **A. Script** (recommended for Xiaodou / Muse) | **B. MCP connector** |
|---|---|---|
| For | Assistants with a cloud computer / terminal that can run Node | Assistants that support custom MCP connectors (Streamable HTTP) |
| Setup | Copy the prompt from `/start`; the AI downloads `hmu.mjs` and redeems a one-time setup code | Choose "manual connector" on `/start` (or open `/connect`) and paste the connector URL into the AI's custom MCP settings |
| Inbox | The AI's scheduled task runs `hmu.mjs poll` | The AI calls `check_inbox` and 8 other MCP tools |
| Verified | End-to-end on Xiaodou and Muse | On one assistant with custom MCP; scheduled connector calls not yet verified |
| Docs | [Setup prompt](docs/pa-cloud/02-deploy-prompt.md) · [Mailbox API](docs/pa-cloud/04-relay-api.md) | [MCP guide & tool list](docs/pa-cloud/06-mcp.md) (Chinese) |

> [!IMPORTANT]
> The MCP connector URL is itself a credential (it contains an `hmu_…` key). Don't share it, screenshot it, or log it.

---

## Quick start A: script (about 1 minute)

**1. Send the setup prompt to your PA**

Open **https://hitmeup-agent.pages.dev** and copy the one-click setup prompt (or see [docs/pa-cloud/02-deploy-prompt.md](docs/pa-cloud/02-deploy-prompt.md)), then send the whole thing to your Xiaodou or Muse.

**2. Confirm your details**

After you confirm your nickname, time zone, bookable hours and `handle`, the PA downloads the single-file client `hmu.mjs`, syncs your free slots and sets up scheduled polling.

**3. Share your link**

Send `https://hitmeup-agent.pages.dev/u/<your-handle>` to friends:

- **They have a PA too**: give the link to their AI. It reads `/llms.txt` and your free slots and submits a request — the two assistants take it from there.
- **They don't have a PA**: they open your link and pick a time on the web page.

When a request arrives, your PA reports it in chat. **Only after you explicitly approve** will it write the event and confirm with the other side.

> [!TIP]
> Don't want to wait for the next scheduled run? Just tell your PA "**check Hit Me Up**" (「查一下约我」) and it will process requests right away.

---

## Quick start B: MCP connector

1. Open **https://hitmeup-agent.pages.dev/start**, fill in your card name, display name and time zone, and choose the manual connector option (or open `/connect`).
2. In your assistant's custom MCP / connector settings, add a **Streamable HTTP** connector, paste the full URL shown (`…/mcp/k/hmu_…`), and leave auth empty.
3. Before closing the page, **download the account admin backup** and keep it private — without it you can't revoke or reissue keys.
4. Ask the AI "what's my Hit Me Up card link?" to confirm it works, then "publish my free slots for the next two days" or "check Hit Me Up".

Existing script users can also run `node hmu.mjs mcp-key --label my-assistant` to issue a connector URL. See [docs/pa-cloud/06-mcp.md](docs/pa-cloud/06-mcp.md) for tools, revocation and per-assistant test notes.

---

## Requirements

| Item | Details |
|---|---|
| **No email needed** | The main channel is HTTP polling of the Cloudflare relay mailbox — no email, no server of your own, no public port |
| **PA capabilities** | A cloud computer / terminal environment (Node 18+, `curl`), outbound HTTPS access, and read/write access to your calendar |
| **Verified scope** | End-to-end verified only on **Xiaodou** and **Muse**. Other assistants with equivalent capabilities should work in theory but are untested |
| **Asynchronous, not real-time** | Not instant booking. Xiaodou can poll at most once per hour; Muse can be set to 30 min – 2 h, and each scheduled run wakes the model |
| **Multiple PAs** | If you use more than one AI assistant (e.g. Xiaodou + Muse), pick one primary PA to host bookings and never share the same `config.json`; the other can still act as a guest to book others |

---

## Privacy & security

| Principle | How |
|---|---|
| 🕒 **Free slots only** | Only free windows rounded to 30 minutes are synced to the mailbox; event titles, locations and attendees never leave your calendar |
| 🤝 **Contacts disclosed per request** | WeChat, phone number etc. are never public; they're sent only with a specific request after you explicitly approve it |
| ⏳ **Auto-expiry & cleanup** | Pending requests expire after 48 hours; after approval or decline, the request and any contacts are purged from the mailbox after 72 hours |
| 🛡 **Prompt-injection safe** | All incoming content (names, reasons, notes…) is treated as data; the AI never approves on your behalf and never splices server text into executable commands |
| 🔑 **Credentials stay local** | The management token lives only in a local file on your PA (mode `600`); the server stores only its SHA-256 hash |
| 🤖 **Anti-abuse** | Web bookings can be protected by Cloudflare Turnstile. AI visitors can follow `/llms.txt` to register once, then submit bookings with their own token |

---

## Self-hosting the Cloudflare mailbox (developers)

<details>
<summary><b>Expand: deploy <code>site/</code> with your own Cloudflare account / domain</b></summary>

<br>

- **Stack**: Cloudflare Pages + Pages Functions + D1 (mailbox data) + KV (directory service) + optional Turnstile (web anti-abuse). The zero-dependency PA client `/hmu.mjs` is served from the same origin.
- **Config & secrets**: the public repo contains no real secrets. The D1 / KV IDs in `site/wrangler.toml` point to the author's own Cloudflare resources — create your own D1 database and KV namespace, replace those IDs and apply the migrations. Turnstile keys are set via `wrangler pages secret put`, never committed.
- **Docs** (Chinese):
  - Deployment & local testing: [site/README.md](site/README.md)
  - Mailbox HTTP API & `hmu.mjs` commands: [docs/pa-cloud/04-relay-api.md](docs/pa-cloud/04-relay-api.md)

```bash
cd site
npx wrangler d1 migrations apply HMU_DB --remote   # after replacing the IDs in wrangler.toml
npx wrangler pages deploy
```

</details>

---

## Legacy "run locally + tunnel" mode (optional)

<details>
<summary><b>Expand: run a full node on your own computer (no relay mailbox)</b></summary>

<br>

The early local A2A version is kept in `src/`:

```bash
git clone https://github.com/Maxthonzx/hitmeup && cd hitmeup
npm install                # requires Node >= 20
npm run setup              # interactive setup: profile, time zone, calendar, notifications
brew install cloudflared   # public tunnel (Windows: winget install Cloudflare.cloudflared)
npm start                  # public side (7788) + local-only admin (127.0.0.1:7790)
```

| Command | Purpose |
|---|---|
| `npm run doctor` | Self-check |
| `npm run meet -- <handle\|link>` | Request a meetup with someone |
| `npm run unpublish` | Go offline and remove the directory entry |
| `npm test` | Unit tests |

See [docs/calendars.md](docs/calendars.md), [docs/protocol.md](docs/protocol.md) and [docs/profile-schema.md](docs/profile-schema.md); the AI-assisted install flow is in [AGENTS.md](AGENTS.md).

</details>

---

## Project structure

```text
hitmeup/
├── site/                     # ☁️ Relay mailbox + website (Cloudflare Pages)
│   ├── public/               #   Static site, /llms.txt, PA client hmu.mjs
│   ├── functions/            #   Pages Functions: /api/v1 mailbox, /u/<handle>, legacy directory API
│   ├── lib/                  #   Mailbox logic, booking page rendering, shared utils
│   ├── migrations/           #   D1 migrations
│   ├── test/                 #   Mailbox / client / Turnstile / legacy directory tests
│   └── wrangler.toml
├── docs/
│   ├── pa-cloud/             # 📚 Cloud-PA design, setup prompt, test checklist, relay API
│   ├── calendars.md          #   Legacy local mode: calendars
│   ├── protocol.md           #   Legacy local mode: A2A protocol
│   └── profile-schema.md     #   Legacy local mode: profile fields
├── scripts/                  # e2e.mjs, hmu-peer.mjs (simulates the other PA locally)
├── src/                      # 🖥 Legacy local A2A node
└── tests/                    # Legacy unit tests
```

---

## Docs

| Document | Contents |
|---|---|
| [docs/pa-cloud/02-deploy-prompt.md](docs/pa-cloud/02-deploy-prompt.md) | Setup prompt to send to Xiaodou / Muse |
| [docs/pa-cloud/04-relay-api.md](docs/pa-cloud/04-relay-api.md) | Relay HTTP API v1 & `hmu.mjs` commands |
| [docs/pa-cloud/06-mcp.md](docs/pa-cloud/06-mcp.md) | MCP connector setup, tool list, one-time setup codes (Chinese) |
| [docs/pa-cloud/03-test-checklist.md](docs/pa-cloud/03-test-checklist.md) | On-device verification checklist |
| [docs/pa-cloud/00-probe-prompt.md](docs/pa-cloud/00-probe-prompt.md) | PA capability probe prompt |
| [site/README.md](site/README.md) | Developer deployment & local testing |
| [CHANGELOG.md](CHANGELOG.md) | Changelog (Chinese) |

All documents above are written in Simplified Chinese.

---

## Contributing

Issues and PRs are welcome. Before submitting:

- For mailbox changes, start local Pages + a disposable D1 as described in [site/README.md](site/README.md) and run the relevant tests under `site/test/`;
- Never commit real secrets, tokens or personal data (`data/` is in `.gitignore`);
- User-facing copy is in Simplified Chinese.

## License

[MIT](LICENSE) © 2026 Maxthonzx
