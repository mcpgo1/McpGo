# Connection architecture: upstream-first

The official OpenAI tunnel-client owns network polling, command delivery,
network retry and backpressure. McpGo does not implement a replacement
transport. Package one pinned upstream version for macOS arm64 and Windows
amd64 using tools/tunnel_client_release.json and verified archive SHA-256.

References:
- https://github.com/openai/tunnel-client/tree/v0.0.21
- https://github.com/openai/tunnel-client/blob/v0.0.21/docs/health.md
- https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker

Use the documented structured /health?details=true control-plane component
before older compatibility evidence. A local liveness/readiness success
does not imply successful remote polling, nor availability inside a particular
ChatGPT conversation. Distinguish network error, timeout, provider failure,
authorization, throttling, queue backpressure and stopped polling. Preserve
real observation timestamps, show both local and provider faults, and do not
invent a retry deadline when the provider is already polling.

The shared active recovery controller guards **local process
replacement only**. The circuit breaker opens after the bounded restart
budget and allows one fenced half-open trial after a 15-minute cooldown
(with jitter after a trial); persisted state prevents a restart loop after
app relaunch. It never retries a terminal command or browser click.
Provider retry, authorization and rate limits must not cause blind restarts.
Terminal and Playwright retain separate observations and recovery budgets.

Release gates: native Windows build and smoke tests, macOS DMG build,
installed upgrade/rollback without losing explicit stop intent, and live
provider checks. See CONNECTION_RECOVERY.md for the single-owner migration, Windows native
background startup, and remaining real-device acceptance boundaries. Do not treat upstream health or
portable tests as proof of real-device availability.
