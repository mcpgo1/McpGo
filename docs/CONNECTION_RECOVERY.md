# Connection recovery pilot (stage 2)

The dashboard and Windows runtime use the same CommonJS TunnelRecovery policy
and consume the independent stage-1 HealthSnapshots. The policy never opens
Chrome tabs or repeats a tool call. It owns each tunnel's automatic restart
attempts independently; core MCP services are not restarted by this policy.

## Dev rollout and rollback

`MCPGO_RECOVERY_MODE` has three values:

* `legacy` (default): stage-1 status, existing process supervision. It is the
  rollback owner; no change to existing installed services is implicit.
* `shadow`: the new controller observes the shared health snapshots and logs
  SHADOW_WOULD_RESTART without process effects. Legacy alone controls the
  processes. Shadow state has its own .shadow file, never the active budget.
* `active`: the common controller alone schedules tunnel restarts. Windows
  disables the legacy tunnel exit timer, health restart and opportunistic
  launch; other core-service timers are unchanged. Use the active tray's
  per-channel Start/Stop or existing Recover action. Exit from the app
  suspends the owner and does not rewrite the user's intent.

On Windows launch an isolated dev Electron instance with the desired environment
variable (PowerShell: `$env:MCPGO_RECOVERY_MODE = 'shadow'`, then the normal
dev launcher; later use `active`). Do not launch it alongside another instance
using the same user data or service ports. On Mac, the existing
`scripts/setup_macos.py` renderer accepts that environment variable for a
**new isolated pilot installation**. Shadow sets the dashboard flag but
keeps previous LaunchAgent behavior. Active renders both tunnel agents with
KeepAlive=false, RunAtLoad=false and an active ownership marker. The dashboard
also gets the mode marker. An active dashboard refuses to act on foreign,
legacy, or still-loaded unconverted agents, even if their plist was edited
on disk. Existing owned plists are deliberately not rewritten by setup.
For an existing dev install, plan the explicit, supervised transition of
these three owned agents and re-bootstrap from the rendered plists only
after integration and approval; changing the shell environment alone will
not switch a registered LaunchAgent. Back up plists and recovery state;
restore the previous mode/three plists on rollback. Do not run setup or
switch agents on the production install as part of this stage.

Mac intent is taken from the existing explicit Dashboard Start/Stop record,
not from a running PID. An unconfigured or absent intent never starts a
tunnel on its own. Windows migrates configured credentials on first active
startup, preserves explicit Stop through app restarts and settings changes,
and resets a channel's retry budget on a genuine credential change. On
Mac, explicit Start/restart re-establishes intent. Stage 5 owns broader
migration/Overview UX.

## Safety policy

* Three ambiguous failed probes, or a confirmed owned tunnel exit, share
  one persisted budget per channel; 5/10/20/40/80/120s backoff plus jitter.
  Attempt reservation is written before the effect. Six attempts per
  15-minute budget, then attention until readiness, explicit settings/intent
  change or a distinct verified failure type. Two successful probes reset
  the budget. A transient missing local MCP or network does not spend it.
* 401/403 latch authorization-required; no automatic restart. 429 respects
  Retry-After delta seconds or HTTP-date (30s controller fallback); the shared
  health probe also honors an explicit header. A live /readyz=503 gets
  diagnostic grace rather than a kill; a later confirmed process exit is
  handled using the same controller and budget.
* The owner, intent generation, and channel process identity are rechecked
  after async probing/drain and before actions. Windows waits for the old
  child to exit before launching a replacement. A replacement's own exit
  cannot create a second retry timer. Mac checks ownership of both the
  saved and loaded launchd configuration before kickstart/bootstrap.
* The controller uses one timer and single flight per channel; explicit
  wake invalidates old evidence and starts a fresh cycle. Windows subscribes
  to Electron resume; both platforms detect a suspended event loop and
  poll interface changes at the normal 5-second cadence. The interface
  signature is never persisted or logged. VPN/routing changes without
  interface changes rely on the regular probe, not an OS online guarantee.
* For a live tunnel replacement, preserve existing drain/PTY and Playwright
  queue/quarantine gates. Further PTY-preserving and unknown browser action
  recovery are stages 3 and 4; the new policy does not replay requests.

## Acceptance boundary

Run the focused Node tests and Mac template/packaging tests on the exact
candidate. Do not call a simulated clock, mocked Windows runtime, or a
rendered plist evidence of real installed Windows/macOS recovery. Both
physical OSes still require the agreed sleep/network/VPN/exit scenarios with
real Chrome, old chat, PTY and jobs, then the 20-cycle pilot and p95 measure.
