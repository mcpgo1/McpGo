# Stage 4: browser execution recovery

Base: 4749bfb7b91422623e0df869c0d9c6afdd8dcb19. Shared Playwright proxy on macOS and Windows. No installed services or user Chrome profile were modified.

- Queue wait: 12 s. Backend navigation: 45 s unchanged on both platforms. Main tool response budget: 55 s; tab checks: at most 15 s each; total local request budget: 120 s (reject before main dispatch if its full allowance no longer fits). The external tunnel/client may disconnect sooner; a disconnect never permits a replay.
- Every upstream browser tool, including implicit tab selection and verification, has a unique durable execution fence. The patched pinned Playwright MCP handler writes a completion marker in finally after the awaited handler settles, including exceptions. Matching terminal replies can also prove completion. Socket close, elapsed time, tools/list, and tunnel health are not completion evidence.
- Quarantine rejects pending waiters, rejects later callers until evidence exists, atomically replaces a proved fence with the recovery read fence, and allows dispatch only after a successful browser_tabs(list). A failed recovery read leaves the queue blocked, but matching terminal completion evidence is retained for transient failures. A dedicated idle recovery timer and subsequent requests can trigger another read-only verification after exponential backoff (1–30 s, also respecting the browser reconnect cooldown). A proven expired session may be initialized again; expired workspace ownership is not restored implicitly. Authorization errors retain the stop rule. If a recovery response is itself lost, matching completion or controlled isolation evidence is still required before another probe. Ordinary healthz/readyz requests do not perform the recovery read, touch tabs or change focus.
- The fence lives in ~/.mcpgo-browser-execution (or MCPGO_EXECUTION_ROOT shared by both processes); the key is the backend port. Do not delete these files to clear a fault. They contain only random execution tokens; no page URLs, commands, action IDs or credentials. A corrupt fence fails closed.
- Lost modifying responses keep mcpgo_action_status unknown for an explicit action ID. A duplicate ID is rejected, including after recovery. A server-completed receipt is not a guarantee of site-side commitment.
- Session expiry clears tab/workspace registries. Old workspace handles fail; the caller must obtain a new one and explicitly select/claim a verified tab. A page-scoped action cannot implicitly acquire an unowned tab. Foreign owned tab rows are filtered from browser tab listings.
- Packaging/dev sync explicitly includes the new module. The pinned patch is applied by the existing npm postinstall/macOS launch path and Windows preview CI.

## Stage 2 integration contract (not a restart controller)

The owner of controlled backend isolation must capture the exact outstanding token via `new ExecutionFence(backendPort).pending()` BEFORE isolating the old executor. After independently proving that the old executor cannot continue touching Chrome, it may call `markExecutorIsolated(token)` from execution-fence.mjs, using the same root. The call rejects stale tokens. It is not an MCP/public operation. The proxy then invalidates old ownership, initializes the replacement session, and performs one recovery read. Replacing a tunnel, a health timeout, or a new PID without proof is insufficient. The proxy never restarts a process. When no completion/isolation proof is available it deliberately remains quarantined. This handoff still needs wiring in the separate stage 2 controller and native extension acceptance.

## Verification

Use an isolated root for the suite:
```sh
MCPGO_EXECUTION_ROOT="$(mktemp -d)" node --test playwright/tests/*.test.mjs
node --test windows/tests/browser-agent-parity.test.cjs windows/tests/package.test.cjs
MCPGO_LIVE_BROWSER_SMOKE=1 MCPGO_SMOKE_RECOVERY=1 MCPGO_SMOKE_REPS=1 MCPGO_SMOKE_CLIENTS=3 node playwright/qa/isolated-chrome-smoke.mjs
```

The opt-in real-Chrome smoke uses a temporary headless Chrome profile, a real patched MCP backend, and a loopback fault relay that drops proxy-facing HTTP responses while the backend continues. It tests an actual DOM counter, one initial click plus exactly one lost-response click, no duplicate-ID replay, read recovery, unknown receipt, and independent workspace counters. It does not use the installed Chrome extension, a production tunnel or Windows OS.
