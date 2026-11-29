# Polling 403 regression — 2026-11-29

Base 4749bfb. On live macOS Dev GUI with shared runtime, bundled tunnel-client
returned both healthz and readyz 200 while Playwright control-plane polling
was rejected with HTTP 403, "Country, region, or territory not supported".
Terminal's poll timestamp was current, Playwright's was ~9 hours old.
Metrics expose process_start_time_seconds and
commands_poll_last_successful_timestamp_seconds; commands_poll_errors_total
has error_kind=other/timeout, not HTTP status. Never classify a cumulative
counter as current auth. Use only owned stderr, correlate current process
start and timestamp with successful poll, and do not expose raw lines.
No bypass of region restrictions, key changes, or live restart.

The isolated acceptance exercises the shared health probe, HealthSnapshots,
overview projection and recovery controller together, with separate live
loopback HTTP fixtures, controlled clocks and persisted state. The integrated
stage 1+2 adapters use the same shared probe: Mac reads a bounded owned
launcher stderr tail, Windows captures only structured denial metadata in its
current child record. Neither stores raw log text in health state. The tests
cover old process logs, a later successful poll, same-second ambiguity,
missing evidence and independent Terminal state. Last successful time is
the poll timestamp, not the scrape time. Missing/stale polling evidence is
not ready. A 120 second freshness window allows a long poll and backoff
without indefinite green; authorization failures are not restartable by
the active controller. Windows preview retains its existing checks and
adds this test. Physical Windows/actual remote control plane and installed
GUI acceptance remain required; do not count a fixture as that evidence.

Read-only live validation: current saved Playwright key could read both
configured tunnel IDs via bundled admin tunnels get; this proves read access,
not poll authorization or ChatGPT connector binding. No key contents or
tunnel identifiers were logged. The live poller still reports a provider
region restriction. The account owner should verify service availability in
their actual region and contact provider support if the rejection is erroneous.
Do not attempt to bypass the restriction or rotate keys without evidence.
