# Terminal transport recovery — stage 3 integration contract

Base 4749bfb. This patch does not create a controller or own a retry timer.
The stage 2 controller retains exclusive restart authority. The Mac launchd
oneshot service and the Windows Terminal child are distinct from their tunnels.
Never restart the Terminal service merely because its tunnel is unavailable.

* GET /health: `server_instance` (random per listener), `active_requests`
  (MCP handler and response flush, even if the caller disconnected),
  `interactive_sessions` (live PTY workers), `jobs.active` and
  `jobs.uncertain` (persistent metadata only), `lost_interactive_sessions`
  (bounded retained receipts from previous Terminal instances).
  Legacy `active` remains the terminal_exec counter.
* `dashboard/terminal-drain.cjs` exports
  `drainTerminal({read,canAct,limitMs=3000}) -> Promise<boolean>`.
  Call it only in the terminal-tunnel replacement adapter, with a fresh local
  telemetry read and stage 2's `allowed()` guard (plus current process identity
  and ownership). Recheck the same guard and identity immediately before acting.
  The 3s drain allows outstanding requests to finish; the last telemetry read
  has a 1.5s timeout. A busy but stable listener after the deadline is not a
  reason to defer indefinitely. Unknown/legacy telemetry or changed server
  instance returns false. The helper never stops, starts or replays anything.
* On confirmed Terminal child exit, stage 2 follows the local service's desired
  state; on Mac the owned launchd service already has KeepAlive. Do not replace
  the live Terminal child to recover its transport. New Terminal health reports
  lost PTYs; authenticated reads using the previous session capability return
  PTY_LOST_TERMINAL_RESTART. The receipt contains a capability hash, not a raw key
  or shell data. Explicitly create a new session; never resend uncertain input.
* Existing mcpgo_recover and job_result remain the read-only path for ambiguous
  terminal_exec/job_start outcomes. Never repeat an uncertain command.
* Integration with stages 1/2/4: preserve their snapshot/controller/Playwright
  changes. In the final stage 2 adapter pass its generation-scoped allowed()
  through drainTerminal and recheck afterwards; preserve independent terminal
  PID validation. Retain terminalActivity in the fresh Terminal snapshot.
  Do not take the old Playwright queue gate in this branch over stage 4's gate.
  Add terminal-drain.cjs to both release allowlists, Mac dev sync, and Windows
  package verifier. No shared service or installed configuration is changed.

Proof: node --test dashboard/tests/terminal-drain.test.mjs terminal/tests/transport-recovery.test.mjs
starts an isolated Terminal on an ephemeral loopback port, with a separate
process as a replaceable HTTP transport. It changes that process PID while
the same Terminal instance, actual PTY PID, shell environment and four Jobs
survive; deliberately loses terminal_exec response; reads the four original
results; checks one marker write; crashes the isolated Terminal and checks
lost PTY receipt plus durable results. It is not a test of the real remote
tunnel-client or Windows ConPTY; those require separate native acceptance.
