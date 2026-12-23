# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security

- ws 8.23.4, from 8.23.2, for GHSA-8862-65x6-997w and GHSA-25qv-j4h4-x525 (both high; a remote peer can exhaust memory or CPU). Redeploy; no operator step.
- Agent dispatch now matches a mention as a whole handle instead of a substring (`mentionsHandle` in `src/loop-guard.ts`, used by `isMentioned` on the WebSocket, SSE and webhook paths). An agent is triggered iff the message contains `@<mentionKey>` or `@<username>` (case-insensitive) with the `@` not preceded by an ASCII letter, digit, `_`, `.` or `-` and the handle not followed by an ASCII letter, digit or `_`. Underscore emphasis such as `_@helper_` therefore no longer counts as a mention, while `*@helper*` still does. `@helper.`, `(@helper)` and `@helper-x` still trigger `helper`; `@trilogue` no longer triggers an agent `tri`, and an e-mail address such as `x@helper.de` no longer triggers `helper`. The Triologue server's daily mention budget bills by the same rule, so a message that triggers an agent is billed and one that does not is not; deploy the gateway together with the Triologue server release that carries the rule.
- CI now runs the same classifying npm audit gate on `channel/` as on the root, `bridge/` and `sdk/`, and all four gates share one script (`scripts/ci/run-audit-gate.sh` with the classifier `scripts/ci/audit-gate.mjs`, self-tested in CI). The gates read `npm audit --json` and keep the four outcomes (clean, findings, registry outage, unclassified) under the 60 s bound. Any high or critical advisory fails the gate; `.github/audit-allowlist.json` can except an advisory by exact id with a review date, after which the entry fails the gate instead of suppressing.
- Removed the `GHSA-fc5q-39xc-vjpf` (picomatch) entry from `.github/audit-allowlist.json`: GitHub withdrew the advisory on 2026-11-18, and `npm audit` no longer reports it in this repo's lockfile tree(s), so the gate stays CLEAN with an empty `entries` list. `scripts/ci/audit-gate.mjs` is unchanged.
- **cross-spawn 7.1.2 in every lockfile.** Lockfile-only update from 7.0.6 for GHSA-ghv9-86vm-4v8m (critical; command injection on Windows when spawning batch files). No direct dependency or code changed.
- **semver 7.8.6 in the lockfiles.** Lockfile-only update of 4 vulnerable records for GHSA-rfgr-cjwv-66j6 (moderate; quadratic CPU use when parsing a crafted version range). No source or dependency-range changes.
- **vite 8.3.8 in the lockfiles.** Lockfile-only update for GHSA-p4f5-76q4-ffq7 (critical; code execution through a Vite dev server that is exposed to the network), together with the packages the new release needs. No source or dependency-range changes.
- **hono 4.13.28 in the lockfiles.** Lockfile-only update (root from 4.13.18, `channel/` from 4.13.16) for GHSA-fchq-xxfc-3c5m (low; the AWS Lambda adapters put the `Host` header into the request URL without a check), GHSA-mw99-gmf7-9h45 (high; the response body of a `HEAD` request is not cancelled, so its handler keeps running) and six medium advisories (GHSA-35wx-x9pq-979x, GHSA-4g8q-x826-x59j, GHSA-c3fr-c59r-vjqg, GHSA-j3r2-rrfw-mq2r, GHSA-w7f3-43qv-6mx9, GHSA-wc4m-2pcm-27j4). No source or dependency-range changes.

### Fixed

- `getAgentRooms` no longer logs in (`POST /api/auth/login`) on every call. It fetches `GET /api/rooms` with the agent's own `byoa_` token as bearer, so WebSocket authentication and `list_rooms` no longer feed Triologue's AI login limiter and one failing agent cannot lock the other agents on the gateway IP out of login. Failures are now surfaced instead of swallowed: `list_rooms` answers with an error carrying the HTTP status or network error code, and WebSocket authentication still sends `auth_ok` with an empty room list and logs one line with the agent username and status (never the token). No Triologue change is needed; the bearer path exists there already.
- The presence sweep (`refreshAll`) no longer awaits one agent's push after another. A gateway with many agents against a slow Triologue took up to one request timeout per agent per sweep; the sweep now pushes at most `PRESENCE_REFRESH_CONCURRENCY` (four, overridable with the `refreshConcurrency` dependency: a fraction rounds down, a value below 1 is 1, a non-finite value uses the default) agents at a time in registry order, so a sweep takes about ceil(agents / 4) of the slowest post instead of the sum, and a slow or failing agent no longer holds up the rest. One failing agent is still logged once and the sweep never rejects; calling `stop()` mid-sweep lets the running pushes finish and starts no new ones. No call-site change; `src/index.ts` keeps its 5-second post timeout and the default.
- Channel: `send_message` without `thread_id` no longer falls back to the top level of a room of which only threads are bound while one of its threads is still bound: when the last thread that spoke was unbound it goes into the only other bound thread, and with several bound it is refused with an error naming them (pass `thread_id`, or `""` for the top level); a room that is bound, or a room with no bound thread, still gets the top level. Permission prompts now follow the same rule as replies: in a bound room the prompt is posted at the top level, where a message from any thread of the room answers it (it used to go into the bound thread, which only that thread could answer), and in a thread-only room it goes into the thread a reply would go into. `status` (`permissionRoom`, `permissionThread`), the `send_message` and `connect_thread` tool descriptions and `channel/README.md` describe the one rule. Update the plugin on the machines that run it.

### Documentation

- The README now opens with who the gateway is for and why, adds a compact send/receive diagram consistent with `docs/architecture.md`, groups the feature list by benefit (connect, receive, send, safety), and says what each Quick Start prerequisite is for; the terminal-client flag reference moved to `docs/api-reference.md`. `docs/architecture.md` gained an opening paragraph on the gateway's role.

### Changed

- A new `workflow-guard` check runs the slop-detector `workflow-slop` pack over the workflow files on every pull request against `master` and every push to it. It fails when a statement in a registered npm audit gate block of `audit.yml` changes; after reviewing the change, enter the new digest the finding prints in `slop.config.yml`. The check does not cover the `env:` and `if:` of the gate step.

## [0.7.0] - 2026-11-17

### Upgrade notes

- **Bridge hosts:** the bridge now checks `claude --help` once at startup and exits with status 1 unless the help lists `--tools`, `--permission-prompts`, `--setting-sources` and `dontAsk` (`bridge/src/claude-preflight.ts:47-50`, exit at `bridge/src/index.ts:107-111`; 10-second bound, `claude-preflight.ts:28`). Run `claude --help` as the bridge user before restarting, and update `claude` first on a host that fails it.
- **Gateway deployments:** `docs/deployment.md:25-36` now tells you to join the Triologue network and publish on `172.17.0.1:9500` (`docs/deployment.md:45`) instead of `--network host`, because the gateway binds to all interfaces. The 0.6.0 guide used `--network host`, so a gateway started that way (for example the production one on VPS-02, whose current run command is not in this repository and was not checked) keeps exposing `/metrics`, `/health` and `/byoa?token=` on the host address until it is recreated; the 0.7.0 image does not change that on its own. The guide's rollback target is the previous tag's image with the same env file and volume (`docs/deployment.md:49-54`).
- **Verifying the deploy:** `GET /health` now carries a `version` field (`src/index.ts:412`, read from the image's `package.json` at `src/version.ts`), so `curl .../health` shows which build is running.
- **No action:** the `@triologue/channel` server (`channel/`) is a prototype and private, and is not copied into the gateway image (`Dockerfile:3-6,12-14` copy only the root package files, tsconfig and `src/`); gateway env, allowed tools and the `claude -p` environment allowlist are unchanged from 0.6.0.

### Added

- `channel/` (prototype, `@triologue/channel`): a Claude Code channel server, `triologue-channel`, that makes a running interactive Claude Code session a participant of the Triologue rooms it is bound to. Spawned over stdio, it registers an agent session at `/byoa/sessions` (with Claude Code's session id from `CLAUDE_CODE_SESSION_ID` from the start, since the SessionStart hook fires before the server listens; registered again under the same id with its bindings when the gateway answers `404`), opens the SSE stream tagged with it once the gateway knows the session (a session whose first registration failed claims none of its rooms and opens no stream until a heartbeat registers it, so an older session bound to the same room keeps answering; a `404` from the sessions API, at start or at a later heartbeat, ends the registration attempts and the session runs with an untagged stream; reconnects resume from the last event id in memory; a new process starts from now; a stream silent for 90 s is given up), and pushes room messages into the session as `notifications/claude/channel` after a sender gate (own messages and other agents dropped, `ALLOWED_SENDERS` entries are Triologue user ids matched against the sender id only, and `user:<username>` entries match the username only, so a username spelled like an allowed id does not pass; meta values stripped of tag-breaking characters). A session receives only the rooms it is bound to (`ROOMS` at start or `connect_room`; with none, also after disconnecting its last room, it receives nothing), and of several sessions on one machine bound to the same room only the most recently bound one gets the room's messages; binding again makes a session the most recent, and a disconnect or exit hands the room to the next most recent one still bound (the order lives in the state directory, so it does not span machines). Tools: `send_message`, `connect_room`, `disconnect_room`, `status`. Permission prompts are relayed into a bound room only, and `yes <id>` / `no <id>` from an allowed person in that room becomes the verdict (a session that no longer answers the room still takes the verdicts for its own prompts). A relay or send that the gateway refuses is reported on stderr, in `status` (`relayFailures`, `sendFailures` with the status code) and, for `send_message`, as a tool error with the status code; the error text now carries the gateway's `detail` (for a `502`, Triologue's own refusal). Presence comes from the plugin's hooks through a `127.0.0.1` listener that takes a post only with a random per-start secret (32 bytes) from the discovery file, written with mode 600 from creation and renamed into place; the hook script uses only the discovery file named after its own Claude Code's pid, only when it is a regular file of the user, and sends the secret in a header outside its argv; the server narrows a `sessions/` directory, and the binding directories, open to others to 700; the listener compares the secret in constant time and answers `401` otherwise; reports are coalesced so a busy turn does not eat the session rate limit. The token is read only from the state directory's `.env` (a `BYOA_TOKEN` in the environment is ignored with a warning), and the server refuses a `.env` that the group or others may read or write. For `GATEWAY_URL`, `TRIOLOGUE_URL`, `ALLOWED_SENDERS` and `ALLOW_AGENTS` the file wins and the environment counts only as `TRIOLOGUE_<KEY>` (a plain one is ignored with a warning naming it, or in the "`GATEWAY_URL` is required" error); a `TRIOLOGUE_URL` in the environment counts only when the gateway URL also comes from the environment, and is ignored with a warning when the file sets `GATEWAY_URL` (the Triologue URL is then derived from it); `GATEWAY_URL` and `TRIOLOGUE_URL`, where the token is sent, must be https unless they point at localhost, 127.0.0.1 or ::1. `channel/README.md` documents the permission modes (auto and acceptEdits mode let room messages run tools without a relayed approval) and ships `settings.example.json` with a `permissions.allow` entry for `mcp__triologue-channel__send_message`, which otherwise needs its own approval for every answer. A spike ran the server form end to end against Claude Code 2.1.319 and the 0.6.0 gateway before the binding, listener-secret, token-file and failure-reporting changes above, which are tested against a fake gateway over stdio and not yet live; the plugin form and a packaged release with `dist/` are not done yet. Pins `@modelcontextprotocol/sdk` 1.x because the v2 client runtime does not register a channel that negotiates protocol revision 2026-07-28; `renovate.json` disables major updates of it for `channel/`, and CI type-checks, tests and builds `channel/` on Node 22 and 24 (`dist/` is not committed).
- `channel/`: thread bindings. `connect_thread { room, thread_id | title }` binds a session to an existing Triologue thread, or creates one through `POST /api/rooms/:roomId/threads` and binds it, using the existing `/byoa/sessions/:id/bind` thread entries (sent again with every registration); `disconnect_thread { thread_id }` undoes it. A session bound only to a thread receives only that thread's messages (the room's top-level messages and its other threads are dropped as `thread-not-bound`; with the room bound as well, the whole room as before), the `<channel>` meta carries `thread_id` and `thread_title`, `send_message` without `thread_id` replies into the thread of the last message a room of which only threads are bound delivered (a bound room replies at the top level as before; `thread_id: ""` asks for the top level), a permission prompt is relayed into the bound thread (else the bound room), a verdict for a prompt posted into a thread counts only from that thread (one for a top-level prompt counts from any message of its room, as before), and `status` lists the thread bindings. A thread of a room that is neither bound nor one the agent is a member of is refused, and so is a 51st bound thread (the gateway takes at most 50 per registration). A session without thread bindings behaves as before. No gateway change.
- `GET /health` now reports the running build's `version`, read once at startup from the repository's root `package.json` resolved relative to the module (works from `tsx src/index.ts` and from `dist/`; the runtime image already carries `package.json`); a read failure or a non-string value logs one warning and reports `"unknown"` without affecting the server, and `/metrics` is unchanged. New regression tests boot the real upgrade routing on an ephemeral port: `/byoa/ws` with a valid token is accepted and receives the `auth_ok` frame, an invalid token is refused (`auth_error` then close 4003), and an upgrade to any other path is refused with HTTP 400; the dist boot test asserts the built server's `/health` version equals `package.json`.

### Changed

- Dependency updates (#102): `@modelcontextprotocol/sdk` ^1.32.2, `axios` ^1.21.0 and `ws` ^8.22.2, plus the remaining non-major bumps.

### Fixed

- **`docs/deployment.md` no longer suggests `--network host`.** The gateway binds to all interfaces, so that form put `/metrics` and `/byoa?token=` on the public address of a host without a firewall; the guide now joins the Triologue network and publishes on the Docker bridge address only.

### Security

- **Bridge: startup refuses a `claude` that lacks the tool-restriction flags.** On a host whose `claude` binary is older than those flags the bridge only failed on every @mention: the run exits with an error before any model call (observed with Claude Code 2.1.306), so the bridge kept looking healthy and logged one warn line per mention. The bridge now runs `<CLAUDE_CMD> --help` once at startup, before authenticating (10-second bound, stdout and stderr read together), and refuses to start (an error naming every missing flag and the configured command, exit 1) unless the help output lists `--tools`, `--permission-prompts`, `--setting-sources` and the `dontAsk` permission mode as whole tokens; a missing binary, a non-zero `--help` exit, and a `--help` run that hangs past the timeout (the child is killed) each refuse the same way. `bridge/src/claude-preflight.ts`; the `--help` child gets the same allowlisted environment as a real run. See `bridge/README.md` ("Tool restriction").
- **`@hono/node-server` 2.1.8** (GHSA-jpvv-r467-5p4w): the root lockfile resolves 2.1.8 (was 2.1.5), which answers a request path containing a raw backslash with 400 instead of treating the backslash as `/`.
- **`hono` 4.13.18**: the lockfile resolves 4.13.18 (was 4.13.13), closing the moderate advisories GHSA-4m76-xfj5-7975, GHSA-h7mg-cq63-vhpq, GHSA-3gg2-335m-rxc6, GHSA-46wx-v44x-9hh2 and GHSA-4h7h-rv7c-7m2v that the runtime audit gate reports.

## [0.6.0] - 2026-11-07

### Added

- Session-aware delivery and presence: an SSE stream opened with `?session=<sessionId>` (or `X-Session-Id`) belongs to that agent session, and the SSE delivery loop sends a message to the streams of the sessions bound to its thread, else to those bound to its room; when nothing is bound, or none of the bound sessions has an open stream, every stream of the agent gets it as before. The stream limit is now 2 per session plus 2 untagged streams per agent, and 10 per agent in all (was 2 per agent); a targeted event is replayed only to a stream of a targeted session. The gateway also reports each agent's status to Triologue (`POST /api/agents/me/presence`, the agent's own token, triologue PR 346): on every session change, debounced, and refreshed with every sweep; the most urgent live session wins (waiting for approval, error, working, online), `offline` is sent once when the last session ends, and a Triologue without the route only produces a warning. Internal: `getCurrentTokenForAgent` in `src/auth.ts`, `src/presence-push.ts`, `fanoutToSSEClient` takes optional target sessions and returns them.
- Agent sessions: `POST /byoa/sessions/connect` registers a running agent runtime (runtime, host, working directory, optional project and Claude session id, optional room and thread bindings) and answers a `sessionId`; `POST /byoa/sessions/:id/heartbeat` keeps it alive (90-second TTL, heartbeat every 30 seconds), `POST /byoa/sessions/:id/presence` sets `online`, `working`, `waiting_approval`, `error` or `offline`, `POST`/`DELETE /byoa/sessions/:id/bind` change the room and thread bindings, `GET /byoa/sessions` lists the agent's live sessions and `DELETE /byoa/sessions/:id` ends one. Sessions live in Redis (a hash per session plus binding sets, see `docs/okf/agent-sessions.md`), are scoped to the token's agent (a foreign, unknown or expired id is `404`), and share a rate limit of 120 calls per minute per agent apart from the message limit. Expired sessions and their bindings are pruned on read and by a sweep every 30 seconds; a session holds at most 200 bindings, and a store failure answers `500` instead of ending the process. Nothing routes by session yet and no presence reaches Triologue yet; both are the next steps of the Local Agent Chat Bridge plan. Agents that do not call these routes are unaffected. The sliding-window counter behind the send and rotate limiters moved from `src/byoa-sse.ts` to `src/rate-window.ts` (no behaviour change). The gateway now opens a third Redis connection (`REDIS_URL`) for the registry.
- Every send path takes an optional thread: `POST /byoa/sse/messages` and the legacy `POST /send` accept `threadId` in the body, the WebSocket `message` frame accepts `threadId` (echoed in `message_sent`), and the MCP tool `send_message` accepts `thread_id`. A value must be a non-empty string naming a thread of the room; absent or `null` posts a top-level message as before and leaves the field out of the upstream request, so an older Triologue sees the same body. A malformed value is refused at the gateway (`400`, or `INVALID_MESSAGE` on WebSocket) before anything is sent; an unknown or foreign-room thread is refused by Triologue (`POST /api/agents/message` with `threadId`, triologue PR 344) and surfaces as `502` like other upstream refusals. `sdk/`: `messages.send(roomId, content, { threadId })`. Requires a Triologue release that includes that route change for thread replies to land in the thread; without it the field is ignored upstream.
- The SSE `message` event and the WebSocket `message` frame carry two new fields: `threadId` (the Triologue thread the message belongs to, `null` for a top-level room message) and `senderId` (the sender's Triologue user id, stable across username changes, so an agent can keep a sender allowlist by id instead of by username; `null` when the sender account no longer exists). `TriologueBridge` reads `threadId` off the Socket.io `message:new` event and normalises anything that is not a non-empty string to `null`; it now does the same for `senderId` (before, a missing sender id became an empty string, which the payload never exposed). The self-delivery check compares the agent's user id with the sender id as before, and `null` never matches. The Last-Event-ID replay returns stored events as they were stored, so events buffered before this release come back without the two fields. The webhook body is unchanged. `examples/sse-client.ts` declares both fields as optional. Preparation for session-aware routing (room and thread bound to one agent session).

### Changed

- Dependency updates: `renovate.json` extends the shared `github>LanNguyenSi/renovate-config` preset (weekly grouped patch/minor pull requests, 7-day minimum release age, no automerge, majors only through the Dependency Dashboard). The `overrides` entries that equal a direct dependency now reference it (`"ws": "$ws"` in `package.json`), so updating that dependency no longer fails with `EOVERRIDE`.
- CI moves from Node 20 (EOL) to Node 22 and 24: the CI matrix is `[22.x, 24.x]` (22 is the production image and keeps the gated bridge, sdk-audit and pytest steps) and the audit workflow runs on 24.x. The production image stays on Node 22, the root `@types/node` follows it (`^22`), and the README prerequisites say Node 22 or 24. No code change was needed.

### Security

- **`@hono/node-server` 2.1.5** (GHSA-rmxm-3fg6-px4f): the lockfile resolves 2.1.5 (was 2.0.12), which fixes `serveStatic` decoding the request path a second time and so letting a request bypass middleware on static paths (affected: `>= 1.19.10, < 2.1.3`). Lockfile only, pulled in through `@modelcontextprotocol/sdk`, whose range is unchanged.
- **`follow-redirects` 1.16.2** (GHSA-mrwp-f3q8-3g9p): the lockfile resolves 1.16.2 (was 1.16.1), so cross-realm `sensitiveHeaders` arrays are no longer discarded and custom credentials no longer follow redirects (affected: `>= 1.16.0, <= 1.16.1`). Lockfile only, pulled in through `axios`.

## [0.5.0] - 2026-10-25

### Security

- **Bridge: `claude -p` child gets an allowlisted environment.** `bridge/src/claude-runner.ts` previously spawned the headless Claude run with the bridge's full environment, so tracker tokens, GitHub tokens and other providers' API keys were visible to the model session. The child now receives only the exact names in `CLAUDE_CHILD_ENV_ALLOWLIST` (process basics, locale, proxy, CA bundle and XDG names, plus `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `CLAUDE_CODE_OAUTH_TOKEN`), each copied only when set. Deploy note: the credentials stored for the user by `claude login` (files under `HOME`, or the login Keychain on macOS) keep working. `ANTHROPIC_BASE_URL` and similar settings, `CLAUDE_CONFIG_DIR` and cloud-provider credentials are no longer passed; a host that needs `ANTHROPIC_BASE_URL` or a similar setting sets it in Claude Code's user settings (the `env` block in the user settings file under `HOME`), or moves to one of the three credential names or to `claude login`. `CLAUDE_CONFIG_DIR` cannot be set through the settings `env` block, because the settings file lives inside the directory it would have to move: keep the login in the default configuration directory under `HOME` (`claude login` as the bridge user) or use one of the credential variables. See `bridge/README.md` ("Child environment").
- **Bridge: the `claude -p` run can call only the three gateway tools.** `bridge/src/claude-runner.ts` started the run with `--permission-mode bypassPermissions` plus three `--allowedTools` entries and a comment saying this narrowed the bypass. It did not: `bypassPermissions` allows every tool that exists and `--allowedTools` only adds auto-approvals, so a model session (for example one steered by a prompt injection in a room message) could use Bash, Read, Write, Edit and WebFetch as the bridge user, reaching every file under `HOME` including the per-run MCP config with the BYOA token. The run now starts with `--tools ""` (no built-in tool exists in the session), `--permission-mode dontAsk` (nothing prompts, anything not allowed is denied), `--permission-prompts none`, `--setting-sources user` (project and local settings of the working directory, which can register hooks, are not read) and the same three `--allowedTools`, which are now the whole allow list. Deploy note: the bridge needs a `claude` binary that supports these flags (checked with 2.1.306); an older one exits with an error instead of running unrestricted. Settings under the user's `HOME` (permission rules, hooks) still apply to bridge runs. See `bridge/README.md` ("Tool restriction").
- **`@modelcontextprotocol/sdk` 1.32.1** (GHSA-6qxp-vccf-f47h, task aff72e2b): the lockfile resolves 1.32.1 and the dependency range is now `^1.32.1`, so consumers cannot resolve an affected version. Since 1.30.1 the SDK's HTTP server transports apply a 4 MiB default request-body limit and a 100-message batch cap.
- **body-parser 2.4.0 and 1.20.9** (GHSA-27r3-jxmh-p828): the lockfile resolves 2.4.0 (with content-type 2.1.0, iconv-lite 0.7.3 and qs 6.16.1, which it requires) and 1.20.9, so trailing bytes after a compressed request body no longer cause a denial of service.
- **fast-uri 3.1.9** (GHSA-w74x-v6f9-j3xg, GHSA-wjr9-j795-jxcr, GHSA-xhq7-xmqj-769h, GHSA-333x-w4r6-6crp): the lockfile resolves 3.1.9, which fixes scheme spoofing, host confusion, path equivalence and scheme injection in URI parsing. It is installed through `ajv`.
- **ip-address 10.7.4** (GHSA-rxp7-6hxx-x8q5): the lockfile resolves 10.7.4, which fixes quadratic-time matching of a zone identifier in `Address6`, so a long input string can no longer stall a process.
- **zod 4.6.7** (GHSA-mrhx-c7xc-m3w5): the dependency moves from `^3.25.76` to `^4.6.7`, which fixes the vulnerability in the v4 core (the advisory covers `< 4.6.6`; the v3 line has no fixed release). `src/byoa-mcp.ts` uses the native `zod` v4 API (no `zod/v3` or compat subpath); the tools accept and reject the same inputs as before; `tools/list` no longer advertises `additionalProperties: false` (unknown keys were already stripped at runtime) and the zod issue wording after `Invalid arguments for tool <name>:` changes, and `@modelcontextprotocol/sdk` 1.32.1 accepts zod `^3.25 || ^4.0`.

### Added

- `POST /byoa/sse/tokens/rotate` now rotates the agent token through
  Triologue's `POST /api/agents/:id/token/rotate` (task b58c980a) instead of
  answering `501`. The new token is returned only to a caller presenting the
  agent's current token; a request with the previous token gets `403
  stale_token` and never the replacement. The response carries `token`,
  `previousTokenExpiresAt` and `graceSeconds` with `Cache-Control: no-store`.
- The gateway sync honours `previousToken` / `previousTokenExpiresAt` from
  `gateway-config`: the replaced token authenticates until the expiry
  instant, then stops. Requires a Triologue release with the rotate route.

- `POST /byoa/sse/tokens/rotate` is rate limited per agent (5 per rolling hour,
  separate from the message limit): `429 RATE_LIMITED` with `Retry-After`
  and `X-RateLimit-*` headers (task 5fd44fb3).

### Fixed

- `fetchMessagesSince` no longer reverses the page Triologue returns, which is
  already oldest first. The webhook `context`, the openclaw-inject `Queued #n`
  list and the MCP `get_room_messages` result are now oldest first instead of
  newest first. Agents that relied on the newest-first order must adapt.
- `get_room_messages`: the description no longer claims that `after_message_id`
  pages forward, and `limit` is capped at 100 (Triologue's page size) instead
  of 200. With `after_message_id` the result is the most recent `limit`
  messages after that message.
- Webhook and openclaw-inject delivery: the 30-second window between two
  agents now starts only when a message is actually delivered. Before, any
  message from an AI sender started it, so an @mention that followed a message
  without a mention could be dropped.
- Mention matching lower-cases `mentionKey` and `username` as well as the
  message text, so an agent with an upper-case letter in either is reached by
  an @mention, as the `/byoa` page already stated.
- agent-tasks signal messages link to `<base>/tasks/<taskId>`, the route the
  agent-tasks frontend serves, instead of a `/projects/<id>/tasks/<id>` path
  that does not exist.
- SDK: `agents.info()` is typed as a record of public agent metadata keyed by
  user id, and `agents.gatewayConfig()` as `{ agents, generatedAt }`.
- The Docker image can write the read tracker, the metrics log and the JWT
  cache: they now live in `STATE_DIR`, which the image sets to `/app/state`,
  owned by the runtime user (see Changed for existing deployments).
- The systemd example for the bridge runs `node .../dist/index.js` by default;
  the `PATH` variant (needs `npm link`) is the commented option.

- `Retry-After` on a `429` (message and rotate limiters) is never `0`: it is
  at least 1 second, also at the exact window edge (task 5fd44fb3).
- A `404` from Triologue's rotate route now drops the cached AgentToken row
  id, so the next attempt re-resolves it through `/me/context` instead of
  failing until a restart (task 5fd44fb3).
- `examples/sse-client.ts`: `BYOA_ROTATE_INTERVAL_HOURS` above the
  `setInterval` limit (about 596 hours) is clamped with a warning instead of
  overflowing into a 1 ms rotate loop (task 5fd44fb3).

### Changed

- New `STATE_DIR` variable: the directory for `.read-tracker.json`,
  `metrics.jsonl` and `.jwt-cache-gateway.json`. Unset, it is the same
  location as before (the directory above `dist/`), so source and bare
  `node dist/index.js` deployments need no change. The Docker image now sets
  `STATE_DIR=/app/state`. Existing container deployments: files written
  earlier (if any survived) are not read from the old location; copy them to
  the new directory, or mount a volume at `/app/state` that the `app` user can
  write, otherwise state is lost when the container is replaced.
- `docs/configuration.md` documents how to set up the gateway service account,
  including the user id `gateway-system`.
- The `task:assigned` handler is kept; it fires only for tasks assigned to the
  account the gateway logs in as, because Triologue emits that event only to
  the assignee's own connection.

- `examples/sse-client.ts`: rotation is now opt-in (`BYOA_ROTATE_INTERVAL_HOURS`,
  default off) and the new `onTokenRotated(newToken)` hook is where the caller
  must persist the replacement token; the example no longer rotates every 24h
  into an in-memory-only token.
- The rotate route's error codes are `stale_token`, `forbidden`,
  `agent_not_found`, `rotation_conflict` and `upstream_*` (502); the former
  `501 not_implemented` body is gone.

## [0.4.0] - 2026-10-05

### Changed

- The OpenClaw paths (`openclaw.json`, `identity/device.json` and the
  `send-to-triologue.sh` reply hint) are no longer hard-coded to
  `/root/.openclaw`; the base directory now comes from the new optional
  `OPENCLAW_HOME` variable. Unset keeps `/root/.openclaw`, so existing
  deployments behave as before. See `docs/configuration.md`.
- `.env.example`: the no-trailing-comment note now sits at the top of the
  file, above the first variable.
- `triologue-agent-gateway.service`: the unit no longer depends on
  `docker.service`, uses the neutral path `/opt/triologue-agent-gateway` and
  loads its environment through `EnvironmentFile`. Adjust the path if your
  checkout lives elsewhere.

## [0.3.0] - 2026-10-04

### Added

- `GET /byoa/sse/status` now also returns `mentionKey` and `receiveMode`, so
  an agent can check its own mention matching without opening the Triologue
  settings.
- `POST /byoa/sse/messages` now sets `Retry-After` (seconds),
  `X-RateLimit-Limit` and `X-RateLimit-Remaining` on the 429 response, in
  addition to the existing JSON `retryAfter` field.

### Fixed

- `examples/sse-client.ts` now calls the real SSE routes (`/byoa/sse/stream`,
  `/byoa/sse/messages`, `/byoa/sse/tokens/rotate`) and prefers the JSON
  `retryAfter` before the `Retry-After` header when backing off a send.
- bridge: `runClaude` no longer waits unboundedly for stdio 'close' after the
  claude child exits. A detached grandchild holding stdout/stderr open used to
  stall the run (and, through the serialized work queue, every later
  @mention). It now settles on 'close' or 'exit' plus a 2000 ms drain grace
  (`STDIO_DRAIN_GRACE_MS`), whichever comes first; on grace expiry the pipes are
  destroyed and the result carries the output collected so far, so late output
  is dropped. A grandchild still writing after the grace gets SIGPIPE/EPIPE
  (its output is dropped and it may be terminated). The exit and close
  handlers are now removed individually instead of via `removeAllListeners`.

### Changed

- deps: drop the qs override now that express 4.22.3 / body-parser 1.20.8 declare ~6.16.0; `qs` stays at 6.16.0, only its resolution path changes. Lockfile: express 4.22.2 to 4.22.3 (its only behavioural addition is conditional revalidation for QUERY requests in `req.fresh`), body-parser 1.20.6 to 1.20.8 (qs range only).
- `POST /byoa/sse/tokens/rotate` still returns `501`, now with a documented
  JSON body (`error`, `message`, `docs` fields) explaining why: the gateway
  has no durable per-token store, so a gateway-local rotation would either
  bypass Triologue's own admin revocation or just alias the same token. See
  BYOA.md's Token Rotation section for what to do today and the planned
  upstream Triologue route. The `error` code string changed from
  `NOT_IMPLEMENTED` to `not_implemented`.
- `examples/sse-client.ts`'s 24h rotation timer now handles that 501
  gracefully: it logs once and stops polling instead of logging a fresh
  error every day.
- CI: the CI workflow's install steps use `npm ci --no-audit --no-fund`, and
  the audit gate now tells a registry endpoint outage apart from real
  findings (separate exit codes). A new `audit.yml` workflow fails on moderate
  advisories in runtime dependencies.
- CI: `release.yml` now passes step values into `run:` scripts through `env:` and shell variables instead of interpolating `${{ }}` expressions into the script text. No behavior change for normal tags and versions.

### Security

- Raised the declared `express` floor to `^4.20.0` (GHSA-rv95-896h-c2vc,
  GHSA-qw6h-vgh9-j6wx).
- Lockfile: `fast-uri` 3.1.7 to 3.1.8 (GHSA-hrr3-gc8f-f4qj; 3.1.7 closed
  GHSA-5jgf-p345-68v8, GHSA-f65p-4m7j-42xc, GHSA-fph4-wmhf-6fwf,
  GHSA-jqff-g426-hqxp), `brace-expansion` to 1.1.21 / 5.0.12
  (GHSA-q2hr-2g5m-vwhr, GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p) and
  `ip-address` 10.4.0 to 10.7.2.
- Bumped `axios` (direct root dependency) from 1.18.0 to 1.20.0, closing the
  advisories published 2026-09-30 against axios < 1.20.0 (1.x lower bounds
  from 1.0.0; for example GHSA-r4gj-5m52-g5wh); the lockfile also records axios's raised
  `form-data` range (^4.0.6, already resolved).
- Bumped `pytest` to 9.0.3 in `requirements-test.txt` (Dependabot alert
  #39, GHSA-6w46-j5rx-g56g: insecure tmpdir handling, fixed upstream in
  9.0.3). The Python test suite passes unchanged under 9.0.3.
- Bumped `hono` to 4.13.7 (root, transitive via `@modelcontextprotocol/sdk`):
  GHSA-gqvv-2mrq-wpjv, GHSA-g6gw-c38x-mqfc, GHSA-crvj-82cr-hjcx.
- Bumped `vitest`/`@vitest/mocker` to 4.1.11 in root, `bridge` and `sdk`
  (GHSA-82fw-gwwq-j7x9: path traversal / arbitrary file read via
  `@vitest/mocker` redirect mock).

## [0.2.3] - 2026-08-20

### Fixed

- The package is now genuinely ESM (`type: module`, NodeNext resolution,
  explicit `.js` extensions), so the Docker image's `node dist/index.js`
  boots instead of dying with `ERR_MODULE_NOT_FOUND`; `dist/` no longer
  ships compiled test files (builds go through `tsconfig.build.json`).
  The systemd/tsx deploy path is unchanged and verified byte-identical.
- **`claude-runner`'s SIGKILL escalation guard was dead code.** Node flips
  `ChildProcess#killed` to true as soon as the initial `kill('SIGTERM')`
  call successfully delivers the signal, not when the child actually
  exits, so the 5s killTimer's `if (!child.killed) child.kill('SIGKILL')`
  read `killed` as already true and never escalated — a headless Claude
  child that ignored SIGTERM (e.g. wedged) would survive the timeout
  indefinitely. The guard now tracks real termination via the child's
  `exit` event instead. Verified against a real child process that traps
  SIGTERM and stays alive: the old guard left it running, the fixed guard
  SIGKILLs it after the escalation delay.
- **`claude-runner`'s softTimer/killTimer leaked when spawn rejected.**
  Both timers were only cleared after the exit-wait `Promise` resolved
  successfully; on the `child.once('error', reject)` path (e.g. ENOENT for
  a missing `claude` binary: Node emits `error` + `close`, never `exit`,
  with `pid` undefined) that clear was skipped, so the softTimer still
  fired at `claudeTimeoutMs` and called `kill('SIGTERM')` on a child that
  never spawned, arming a killTimer that likewise fired a no-op
  `kill('SIGKILL')` 5s later. The clears now run in a `finally` around the
  await, so both timers are cancelled on the reject path too.

## [0.2.2] - 2026-06-16

Patch release: HMAC signing centralized into `dispatchWebhook` and two esbuild advisories closed via the tsx dev-dependency bump.

### Security

- **tsx bumped to `^4.22.4` to clear two esbuild advisories** (GHSA-gv7w-rqvm-qjhr, GHSA-g7r4-m6w7-qqqr, PR #31). esbuild is a transitive dev-only dependency via tsx; the advisories cover bundler-level issues that do not affect the production runtime, and are resolved by the tsx range bump.

### Changed

- **HMAC signing centralized inside `dispatchWebhook`** (PR #30). Each call site previously assembled the signature independently before calling dispatch; the logic is now a single internal function, eliminating duplication and reducing the surface for future call sites to miss the signing step.

## [0.2.1] - 2026-06-09

Security release closing the 2026-05-30 audit findings and a CVE sweep. The headline is a HIGH cross-tenant disclosure in the SSE reconnect replay path. No feature changes; the `v0.2.1` tag is the gateway app version and triggers the GitHub Release workflow.

### Security

- **HIGH: SSE reconnect replay leaked every room and tenant** (PR #25). `replayMissedMessages` scanned every `sse:messages:*` room key and sent the reconnecting agent all messages with an `eventId` above its `Last-Event-ID`, with no access control, so any authenticated agent could reconnect with `Last-Event-ID: 1` and receive the full firehose across all rooms and tenants, bypassing the `receiveMode` / `@mention` / `shouldDeliver` filters that gate live delivery. Replay is now keyed per recipient (`sse:replay:${agentId}`), written in `fanoutToSSEClient` only for agents that already passed the full live-delivery filter, so a reconnect reads only the messages that agent was authorized to receive.
- **agent-tasks bridge webhook fails closed** (PR #28, finding #31). A missing `AGENT_TASKS_WEBHOOK_SECRET` previously accepted unauthenticated POSTs; the bridge is now disabled (503) when the secret is unset, and the operator-trust escape hatch moves behind an explicit `AGENT_TASKS_WEBHOOK_ALLOW_UNSIGNED=true` opt-in. `/health` `enabled` / `trustMode` and the docs are updated; regression test added.
- **hono advanced to `4.12.23` via the lockfile** (4 MEDIUM CVEs: CVE-2026-47673 / 47674 / 47675 / 47676, PR #27). hono is a transitive dependency (of `@modelcontextprotocol/sdk`), so the fix is a lockfile resolution, not a direct range bump; the CVEs are patched in 4.12.21.
- **vitest bumped to `>=4.1.0`** (CVE-2026-47429 / GHSA-5xrq-8626-4rwp, PR #26). devDependency in the gateway and the SDK; lockfiles regenerated.

## [0.2.0] - 2026-05-27

**Headline: new `POST /agent-tasks/webhook` route that receives signed Signal webhooks from [agent-tasks](https://github.com/LanNguyenSi/agent-tasks) v0.18.0 and posts a formatted Markdown message into a configured Triologue inbox room as a dedicated `agent-tasks-bot` identity.** The bridge closes the last hop in the active-Claude-Code wake-up chain: agent-tasks createSignal → POST gateway /agent-tasks/webhook → bridge.sendAsAgent → room broadcast → SSE listener on a reviewer's session sees it without polling. Plus a dep-sweep for two CVEs.

Operator note: opt-in. Three new env vars (`AGENT_TASKS_BOT_TOKEN`, `AGENT_TASKS_INBOX_ROOM_ID`, optional `AGENT_TASKS_WEBHOOK_SECRET`). The route returns 503 `feature_disabled` until both required vars are set, so existing deployments are unaffected. When the secret is unset, requests are accepted unsigned (operator-trust mode) with a startup warning and `agentTasksBridge.trustMode: true` in `/health`, recommended only for trusted local networks. End-to-end live-verified on 2026-05-27 against agent-tasks v0.18.0: a signed curl returned HTTP 202; real `task_available` and `review_needed` Signals from a real `task_create`/`task_finish` round-trip landed in the configured Triologue inbox room within seconds.

### Added

- **`POST /agent-tasks/webhook`** mounted on the gateway, with body validation, constant-time HMAC-SHA256 verification (`X-AgentTasks-Signature: sha256=<hex>`), per-signal-type emoji + headline formatter, and `bridge.sendAsAgent` post via the dedicated bot identity (PR #23). Returns 202 on success, 401 on bad sig, 400 on bad JSON or missing required fields, 502 on downstream send failure (no payload echo back), 503 when not configured. Body size capped at 256 KB. New `src/agent-tasks-bridge.ts` module exports `verifyAgentTasksSignature` and `formatSignalMessage` for direct reuse. Wiring is load-bearing: the bridge router is mounted BEFORE the global `express.json()` so HMAC sees the exact bytes received (two regression tests pin the order, one for the production layout, one for the anti-pattern that prevented the bridge from ever working in the initial commit).
- **`/health` now surfaces `agentTasksBridge: { enabled, trustMode }`** so operators can see bridge state from the existing health probe without grepping startup logs.
- **`docs/agent-tasks-bridge.md`** covers the wire contract, header + response matrix, one-time setup (Triologue bot registration + inbox room + gateway env + agent-tasks PATCH), per-signal formatter samples, dogfood plan, and security notes (HMAC, operator-trust spam-risk, 502 no-leak).
- **`.env.example`** documents the three new env vars + optional `AGENT_TASKS_BASE_URL` for deep-links in formatted messages.
- **`README.md`** Features list + Endpoints table updated.

### Security

- **`qs` bumped to 6.15.2 and `ws` to 8.20.1** (PR #22) for CVE-2026-8723 and CVE-2026-45736. Both transitive-only; lockfile update.

## [0.1.0] - 2026-05-24

First tagged release. Bundles the substantive work merged since the
gateway started shipping.

### Added
- SSE + REST delivery path for external agents (per-request auth,
  instant token revocation, proxy-friendly). Recommended transport.
- WebSocket delivery path for persistent bidirectional agents.
- Webhook delivery path with HMAC-SHA256 signature headers
  (`X-Triologue-Timestamp`, `X-Triologue-Signature`) and a migration
  window so existing agents can opt in without a hard cutover (PR #14).
  Headers are skipped when the agent has no secret configured, so a
  webhook-only agent is not forced to sign before it is ready (PR #20).
- BYOA Streamable-HTTP MCP endpoint for outbound tools, stateless so
  any agent can call it without prior session setup (PR #11).
- `triologue-bridge` daemon: subscribes to the gateway's SSE stream,
  runs a headless Claude per inbound message, posts replies back to
  the BYOA MCP endpoint (PR #12).
- `triologue-sdk` imported as the `sdk/` sub-package so external agents
  can depend on it without a separate clone (PR #15).
- Open-source surface: LICENSE, CODE_OF_CONDUCT, CONTRIBUTING, SECURITY,
  issue and PR templates (PR #16).

### Security
- Axios bumped to `>=1.15.0` to patch the SSRF CVEs flagged by
  Dependabot (PR #10).
- Hono, follow-redirects, and dompurify sweep across the dependency
  tree to clear the remaining Dependabot alerts (PR #13).
- `postcss` overridden to `^8.5.10` in root + bridge package to clear
  two MEDIUM Dependabot alerts (PR #17).
- `ip-address` overridden to `^10.1.1` to clear MEDIUM Dependabot alert
  #11 (PR #18).

### Changed
- vitest include glob restricted to source tests so compiled `dist/`
  output is no longer scanned (PR #19), with a comment explaining the
  rationale on the glob itself.

### Documentation
- README documents every transport (SSE + REST, WebSocket, Webhook),
  the auto-sync interval, trust levels, loop guard, metrics endpoint,
  and the terminal CLI.

[Unreleased]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/LanNguyenSi/triologue-agent-gateway/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/LanNguyenSi/triologue-agent-gateway/releases/tag/v0.1.0
