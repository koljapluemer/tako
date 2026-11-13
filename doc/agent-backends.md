# Agent backends

A request, spoken in VR, goes to one of two agent backends. Both use the same
tools, prompt and trace format.

| Backend | Where the loop runs | What it needs |
|---|---|---|
| `openai` (default) | In the page: `viewer/src/agent/openai-backend.ts` calls OpenAI's Responses API through `api/server.mjs`, then runs tools directly on the open document | An OpenAI key in the repository `.env` |
| `claude` | On the PC: `just vr-agent` runs Claude CLI, whose tool calls reach the page through the MCP bridge on 47833 | Claude Code installed and signed in |

Choose on the wrist panel's **Agent** row (OpenAI | Claude). The lit choice is
the one answering requests. A choice that isn't available is dimmed and can't be
picked:
- OpenAI is unavailable when the API service has no `OPENAI_API_KEY`.
- Claude is unavailable when `just vr-agent` isn't running.

If the chosen agent becomes unavailable, requests go to the other one, and the
panel shows that switch. The agent can't change while a request is running.
The choice is remembered per browser; OpenAI is the first-time default.

## Setup for the OpenAI backend

Copy `.env.example` to `.env` in the repository root and set `TAKO_PASSWORD` and
`OPENAI_API_KEY`. Then run `just vr`, or `just viewer` for a desktop tab, and log
in. Changes to `.env` need a viewer restart.

The page calls `/api/openai/v1/responses` with a placeholder key. The API service
(`api/server.mjs`) checks the session cookie, then forwards the body to OpenAI with
the real key and no other client headers, so the key never reaches the browser. It
forwards no other OpenAI endpoint. In production the service runs in the `api`
container ([deployment.md](deployment.md)). In dev, the Vite server runs it with
the secrets from `.env`, restarts it if it stops, logs it to `work/api.log`, and
proxies `/api` to it.

## Models

Models are chosen in code, not configured: `viewer/src/agent/model-policy.ts`
holds the choice, its reasoning and its sources.

- **Start:** every request starts on `gpt-6.1-sol` at medium effort ($2 / $0.10
  cached / $10 per 1M tokens, OpenAI's balanced model).
- **Escalation:** a request moves to `gpt-6-astra` at high effort ($10 / $1 / $50)
  for its remaining turns once two scripted edits have failed in it, or after 12
  turns. The next request starts on `gpt-6.1-sol` again.
- **Not used yet:** `gpt-6.1-terra` and `gpt-6-luna` are cheaper, but nothing
  shows yet that they write correct IfcOpenShell scripts.

Change the policy based on what `just trace-report all` shows from real use:
failures, edits the next request undid or revised, escalations, and cost per
request.

## How the in-page loop works

- **Shared definitions.** `viewer/src/agent/agent-spec.json` holds the tool
  definitions (JSON Schema), the instructions, the VR prompt and the status texts.
  The MCP bridge serves the same file to Claude.
- **The loop.** Each model call sends the earlier conversation, the request and
  this request's items. Tool calls run one at a time through the shared tool
  runner (`tool-runner.ts`), which fills schema defaults and checks required
  arguments. The loop ends when a reply has no tool calls, or after 25 turns or 10
  minutes.
- **Caching.** Instructions and tools come first and never change, so requests
  share a cached prefix. The prompt cache key is fixed per page session.
- **No stored state at OpenAI.** Requests use `store: false`, and encrypted
  reasoning is passed back between tool calls in the same request.
- **Large outputs.** A tool output over 12,000 characters is cut, with a note
  telling the model to narrow its query. `kit_help` is exempt.
- **Memory.** `history.ts` keeps the latest request complete, so follow-ups like
  "make it wider" work. Older requests shrink to a digest: what was asked, tool
  calls with their parameters, what changed, errors and the reply. Facts about the
  building are not kept, because the agent can query them again.

See [agent-tracing.md](agent-tracing.md) for reading traces from real use.
