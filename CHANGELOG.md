# Changelog

## [Unreleased]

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
