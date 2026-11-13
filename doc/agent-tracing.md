# Agent tracing

Every agent session writes one JSONL file to `work/traces/`: the in-page OpenAI
agent through the dev server, `just vr-agent` (Claude CLI) directly. There is no
benchmark suite; insight comes from tracing real use and reading it back.

## Events

Both backends write the same request-level events, so they can be compared:

| Event | Fields |
|---|---|
| `request` | `text`, `context`, `record_ms`, `transcribe_ms`, `backend`, `model`, `effort` |
| `turn` | one model call: `turn`, `model`, `tokens` (`input` includes `cached` and `written`; `output` includes `reasoning`), `tools` it called. OpenAI adds `ms`, `chars` (prompt size split into the fixed `prefix`, `earlier` requests and the `current` one) and `cache` (OpenAI's cache diagnosis). Claude CLI gives `gap_ms`, the time since its previous message, tool calls included |
| `tool` | one tool call, with its phases (below) |
| `escalate` | the in-page agent moved to a stronger model mid-request: `from`, `to`, `effort`, `reason`, `turn` |
| `result` | `model` (the last one used), `ok`, `turns`, `ms`, `model_ms`, `tool_ms`, `tokens`, `cost_usd` at list price, `reply` |
| `model` | one attempt to open a model in web-ifc (below) |

Traces written before 2026-11-13 have only Claude's raw stream events
(`claude`), which the report still reads.

## Reading traces

- `just trace-report` shows the newest session request by request: turns with
  their tokens and cache use, tool calls with their phases, and the outcome.
  `just trace-report path/to/file.jsonl` reads a specific one.
- `just trace-report all` aggregates every trace, and `just trace-report all 7`
  the last seven days. It reports:
  - failed requests, and how often and why requests escalated to a stronger model
  - how many edits the very next request undid or revised (a sign the edit missed)
  - time per request and the share of it spent waiting for the model
  - turns
  - cost and how much input was served from cache, with OpenAI's reasons for cache misses
  - each tool's call count, errors and time
  - the slowest edit phases
  - the most common tool errors

Phases of a `tool` event, in milliseconds:

| Phase | Meaning |
|---|---|
| `snapshot_ms` | Counting classes and saving the pre-edit model for rollback |
| `apply_ms` | Applying the command, including any script |
| `serialize_ms` | Writing the edited model to bytes |
| `reopen_ms` | Reopening the edited model to confirm it parses |
| `persist_ms` | Saving the revision to OPFS |
| `render_ms` | Rebuilding all geometry |
| `swap_ms` | Swapping the built geometry into the scene and refreshing the project picker |
| `pyodide_load_ms` | Python cold start, reported by the first script after it; usually absent, since Python starts when the agent connects |
| `open_ms` | Python parsing the IFC; 0 when it reused the model it kept |
| `index_ms` | Building `si`; 0 if the script didn't read it or reused the cached index |
| `exec_ms` | Running the script, excluding `index_ms` |
| `verify_ms`, `write_ms` | Checking changed elements and writing the IFC, for committing scripts |

Traces recorded before these phases existed have `publish_ms` instead of
`swap_ms`, and no other phases.

A `model` event records one attempt to open a model in web-ifc, with `ok: false`
when it failed. The browser replays its last 20 when it connects to a bridge, so a
trace can start with opens that happened before the session. Use `at`, the time
the browser opened the model, rather than `ts`. A socket reconnect can repeat them.
