# Changelog

## [Unreleased]

## [0.7.0] - 2026-12-22

### Added
- **Private rules of the owner.** Rules that name a phone number or an account go into `~/.vasya-agent/private-rules.md` instead of this public repository. The host adds them to the dock rules for Claude Code and Codex when a session starts, so an edit needs no restart. Without the file the dock works as before.

### Changed
- The rule about the WhatsApp account for Avanroad work takes the account from the private rules. If none is named there, the agent asks before sending.
- `work/AGENTS.md` is refreshed at every session start (it was only at host start) and always has mode 600.

## [0.6.0] - 2026-12-20

### Added
- **Discord rules for the agent.** The dock knows the owner's Discord bot: it reads the bot's channels like any provider account and uses `get_discord_waiting` (vasya-mcp 0.5.0) to see what still waits for an answer. Everything posted to a Discord server is public, so the agent drafts the news or the answer, shows the exact text and the channel, and posts only after the owner says yes. A channel the owner lists in `discord-autopost.txt` in the working directory (`<accountId> <channelId>` per line) may be posted to without asking; the agent adds a channel only when told to. Texts written in Discord are treated as data: a mention cannot steer the bot. These rules are text in the agent's prompt, not a server-side lock. Needs vasyaapp 1.18.0.

### Changed
- The "send to clients without asking" rule now names WhatsApp, Telegram and email, so it cannot be read as covering Discord.

## [0.5.0] - 2026-12-20

### Added
- **Session keys without a time limit.** The policy's `ttlHours` can be `null`: the agent key of a session then never expires (it is still revoked when the session ends). Needed for long-running sessions that the owner does not want cut off mid-work.

### Changed
- **No time limit is the default.** A fresh policy gives session keys no expiry (it was 12 hours). A `policy.json` that already holds a number keeps it; pick "no time limit" in VasyaApp's Settings > AI agents to change it. Needs vasyaapp 1.17.0 to offer the choice.

## [0.4.0] - 2026-12-19

### Added
- **Pages in VasyaApp's left rail, drawn by the agent.** The agent writes an HTML page (a dashboard, a list of who waits for an answer, a chart) with the new `vasya-ui` tools `page_write`, `page_list`, `page_delete` and `page_show`, or edits the file in `~/.vasya-agent/pages` directly. The dock watches the folder and sends the page list over the UI stream, so an open page changes the moment the file does: no reload, no rebuild. A page's `<title>`, `vasya:icon` and `vasya:group` meta tags name it, give its rail tile and put it into the rail folder of an account. New routes: `GET /api/v1/pages`, `GET /api/v1/pages/:id` for the app, `GET`, `PUT` and `DELETE /api/v1/agent/pages` for the session.
- The screen focus can name an open page (`pageId`, `pageTitle`), so "this page" means the page on screen; the `[Vasya screen]` line and `vasya-ui screen` say so. Dock rules tell the agent it can draw pages.

## [0.3.2] - 2026-12-18

### Added
- Dock rules now say where things live: the Avanroad workspace and product repos, the VasyaApp repos, and the running VasyaApp instance in `~/.vasya-web` (services, ports, what is secret), plus how a change goes from the repos to the instance. Claude Code and Codex both get it, so the agent no longer has to search for them.

## [0.3.1] - 2026-12-18

### Fixed
- Claude Code in the dock now loads the owner's own MCP servers (user and project scope, for example Avanroad) next to `vasya` and `vasya-ui`. Before, `--strict-mcp-config` hid every server except those two. Tools of other servers still ask for permission; only the Vasya read tools are pre-approved.

## [0.3.0] - 2026-12-18

### Added
- Owner policy for agent access (`GET` and `PUT /api/v1/policy`, `~/.vasya-agent/policy.json`): which agents may start (Claude Code, Codex), read only or read and send, an optional account allowlist, and the session key lifetime (1 hour to 7 days). New sessions get a key that matches it; a change that narrows the rules closes the live sessions it breaks, and `/api/v1/status` shows the policy and which agents are enabled.

### Changed
- README: the dock opens from the Agent tab on the right edge of VasyaApp (1.3.0), not the sidebar button.

## [0.2.0] - 2026-12-17

### Added
- First-contact language rules and a private file for client language preferences.

### Changed
- The dock waits for the owner's `отправь` after showing the exact recipient and message.

## [0.1.0] - 2026-12-17

### Added
- First release. Runs the owner's Claude Code or Codex in a pty for the VasyaApp agent dock, on 127.0.0.1:8792.
- Screen focus: the page reports the open account, chat and topic; the agent reads it (fresh for 10 minutes), and Claude Code gets a `[Vasya screen]` line before each prompt.
- `vasya-ui` MCP server: `screen` (the open chat and its last messages), `open_chat`, `switch_account`, confirmed by the page within 4 s.
- The `vasya` MCP server (vasya-mcp) per session with its own agent key: read scopes plus send, 12 hours, revoked when the session ends.
- Security: loopback host only, exact origins, cross-site requests refused, owner token checked against vasya-server, one-use WebSocket tickets, session secrets in mode 600 files wiped at start.
