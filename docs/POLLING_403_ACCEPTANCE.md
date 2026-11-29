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

The isolated acceptance test exercises the actual health evaluator and recovery
controller with a local HTTP fixture and explicit polling evidence. It does not
yet prove production adapter wiring. On the final stage 1+2 SHA, feed the same
evidence into both Mac and Windows health/recovery adapters (one shared probe),
and assert the real overview snapshot and persisted lastHealthyAt. Wire
Windows to per-generation stderr capture and Mac to current owned tunnel log
bounded tail; never use logs from another channel. Confirm a new successful poll
clears an old 403 even if the line is retained, and a missing/stale signal does
not promote local 200 to ready. Preserve Windows preview and run the test on
the exact integrated SHA. No live service changes are needed for this fixture.
