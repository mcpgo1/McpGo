# Connection recovery — upstream-first

The official OpenAI tunnel-client owns network polling, backpressure, retries
and result delivery. McpGo's common TunnelRecovery controller owns only
local poller replacement. The former runtime legacy controller is no longer
loaded or packaged; its source is retained for historical compatibility tests.

## Ownership

- macOS: launchd keeps the dashboard agent alive. The dashboard is the sole
  tunnel replacement owner once both on-disk and loaded LaunchAgent ownership
  are verified. Newly rendered tunnel plists disable KeepAlive and RunAtLoad.
  Existing loaded legacy agents are not automatically stopped or overwritten.
  An explicit, drained tunnel recovery (or explicit stop/start) migrates the
  selected agent after launchctl confirms its absence. An inspection timeout
  or foreign ownership never counts as absence.
- Windows: the Electron main process owns Runtime and the common recovery
  controller. The window/renderer can close or crash without stopping it.
  When the existing autostart preference is enabled in a packaged app, use
  Windows Task Scheduler in the logged-in user's interactive session, with
  limited rights, IgnoreNew and three bounded restart attempts at one minute.
  No task is registered in dev. Normal explicit Exit stops the agent.
  The scheduler protects the instance it starts at logon, not an independently
  started instance before the next logon.
- Windows pollers are non-detached, using Node/libuv's process-lifetime
  mechanism. Before spawning a poller, confirm there is no matching existing
  process in the current interactive session using native Win32 process
  inspection. Never kill an unknown process. If a legacy orphan or an
  inaccessible process blocks the check, report the problem rather than
  duplicate polling. A recovered agent cannot promise recovery of orphaned
  core services; foreign occupied ports still fail closed.

## Health and recovery

- One per-channel single flight and persisted retry budget for local process
  replacement. Three ambiguous failures or a confirmed process exit enter
  the budget. After six attempts the breaker opens, then admits one fenced
  trial after a cooldown. Two healthy observations clear the budget.
- No restart just because upstream reports a network error, a long poll,
  HTTP 503 readiness, backpressure, authorization failure or rate limit.
  Use the official health schema; compatibility fallback is only for older
  clients without it. Never infer the health of a specific ChatGPT chat.
- Explicit Stop is persisted. Wake/network changes invalidate earlier
  evidence. Ownership, desired generation and local process identity are
  checked before replacements, with drain and quarantine gates. The
  controller does not replay commands or browser clicks.
- Manual controls are independent by channel. UI monitoring continues while
  another channel is busy. Transport failures and local service failures
  are independently visible, with observation times and next attempt.

## Upstream references

- https://github.com/openai/tunnel-client/blob/v0.0.21/docs/health.md
- https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker
- https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasksettingsset
- https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtaskprincipal
- https://github.com/libuv/libuv/blob/v1.x/src/win/process.c
- https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects

## Local verification / release gates

Run portable regression tests, actual macOS plutil fixture and Swift typecheck.
Native Windows task registration, owner discovery, crash recovery and
uninstaller need isolated Windows validation. Native DMG packaging and
installed upgrade/rollback on both platforms are separate release gates.
No production service is changed by the source-only local integration.

## Long-poll transport compatibility

Use the official OpenAI `--control-plane.poll-timeout` with a McpGo default of 15 seconds on both platforms; `CONTROL_PLANE_POLL_TIMEOUT` can override it. Keep the upstream deadline guardrail and retry policy. On the 2026-11-30 Mac dev network, 30-second empty polls repeatedly failed with network_error while a 15-second Terminal comparison completed consecutive polls. This is a transport compatibility tuning, not proof that a particular VPN or upstream intermediary is at fault. Shorter empty polls increase request frequency; do not add a second polling loop.

## Idle Chrome health confirmation

The proxy retains the five-minute freshness bound for actual Chrome evidence. After a previously confirmed browser connection, it checks idle evidence every 30 seconds and requests only a read-only browser_tabs(list) when the last success is at least 60 seconds old. It uses the existing private session, idle queue acquisition and durable execution fence; busy or quarantined queues are skipped. It does not create a workspace, select or open a tab, or start an unverified initial connection. HTTP healthz itself remains passive. Only a completed tab-list result renews the observation. Explicit disconnects and unproved responses remain failures/unknown rather than false green.
