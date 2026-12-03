# AI Assistant Stage 2

The backend serves the authenticated API at `/api/v1/ai` on the existing port 3000 workflow. Start it with `npm run dev` from the API repository. Keep `AI_LIVE_ENABLED=false` or omit it for local development without OpenAI calls. Conversations, history, feedback and local replies remain available. Generated academic and Guide-grounded answers require an enabled provider. Guide routing remains independent.

## Private configuration

Set these variables in the private backend `.env` or supply them to the backend process. Live mode requires `OPENAI_API_KEY` and a spending ledger. The default `AI_SPEND_LEDGER_DRIVER=file` requires `AI_SPEND_LEDGER_PATH` to point to an initialized journal in a private, durable directory. `AI_SPEND_LEDGER_DRIVER=postgres` uses the application database after migration `0023` and runtime grants. [Hosted configuration](production-deployment.md#durable-ai-spending-on-the-free-stack)

| Variable                                                    | Default and allowed settings                                                                    |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `AI_LIVE_ENABLED`                                           | `false` or `true`                                                                               |
| `AI_GENERATION_MODEL`                                       | `gpt-6.1-terra` by default. Also accepts `gpt-6-luna` or `gpt-5.4-mini-2026-03-17`.             |
| `AI_GENERATION_REASONING`                                   | `low` for Terra and `none` for the other models by default. Accepts `none`, `low` and `medium`. |
| `AI_GENERATION_INPUT_TOKENS`                                | `6000`, accepts `2048`–`6000`                                                                   |
| `AI_GENERATION_OUTPUT_TOKENS`                               | `1200`, accepts `64`–`1600`. Includes reasoning.                                                |
| `AI_GENERATION_DEADLINE_MS`                                 | `45000`, accepts `1000`–`45000`                                                                 |
| `AI_REQUESTS_PER_MINUTE`, `AI_REQUESTS_PER_DAY`             | `5` and `50` per user. Allowed ranges are `1`–`5` and `1`–`150`.                                |
| `AI_GENERATION_CONCURRENCY`                                 | `3` across the backend. Accepts `1`–`3`. Each conversation allows one active attempt.           |
| `AI_DAILY_SPEND_MICROUSD`, `AI_CUMULATIVE_SPEND_MICROUSD`   | `500000` and `2000000` ($0.50 and $2.00). Allowed maxima are `1500000` and `4000000`.           |
| `AI_CUMULATIVE_PROVIDER_CALLS`                              | `10000`. Positive values up to the default.                                                     |
| `AI_CUMULATIVE_INPUT_TOKENS`, `AI_CUMULATIVE_OUTPUT_TOKENS` | `20000000` and `4000000`. Positive values up to the defaults.                                   |

Provider pricing and model access may change. Check the provider before authorizing a live run. [OpenAI model pricing](https://openai.com/api/pricing/)

## Persistence and provider behavior

- The application session scopes private records to their owner. Admission saves the user turn, assistant attempt and request key before any provider work. Retrying the same request key returns its saved generation IDs. Regeneration appends an attempt to the latest turn. History supplies up to four preceding turns and selects the most recent completed attempt for each.
- Stage 1 hybrid retrieval considers a bounded follow-up query and the optional current `contextArticleId`. Instructions, untrusted evidence, bounded history and the current question are distinct in the Responses payload. The model sees source labels assigned by the backend. PostgreSQL stores the canonical Markdown and exact Guide citation revisions. A publication or revision change before commit fails the attempt. Historical citations follow the shared availability rules.
- The response streams `start`, ordered provisional `delta` events, and a saved `done` or `error`. Idle connections receive comment heartbeats. A closed connection, explicit stop, revoked session, deadline or backend shutdown aborts active work. A client that loses the terminal event uses generation status or history. An expired attempt is reconciled when its conversation next admits a request or inspects the generation.
- An incomplete generation uses the existing `failed` state and `AI_PROVIDER_INCOMPLETE` code. The `error` event can include a saved partial `body` for academic answers without Guide evidence. Status and history return the same body. Unverified Guide fragments are excluded from durable history. Completed academic answers can have an empty citation list. The campus-count reply uses fixed links to the official Contact Us page and Climate Action Plan.
- Authentication, input validation, idempotency and quota admission run before provider work. Local checks also reject direct instruction extraction, likely credentials, unauthorized record requests and clear off-topic abuse. Requests that need verified university facts still require supporting Guide evidence, apart from curated official answers. Paid search needs tool charges bounded and reserved in the spending ledger before it can be enabled.
- Responses uses `store: false`, standard processing and zero tools. PostgreSQL records per-user request quotas and token reservations. Each provider call also reserves its conservative bound in the journal before dispatch. Reported usage settles the reservation. An uncertain outcome retains the bound. Both query embedding and answer generation share the journal. Each reservation permits one POST attempt with zero retries. Application charges are grouped by the UTC dispatch date. Stage 1 operator CLI commands have their own authorization and are outside this journal.
- File journal updates use an exclusive lock and a synced append. A missing, corrupt or locked journal blocks dispatch. The PostgreSQL ledger serializes reservations and settlements with a transaction advisory lock. It commits a reservation before dispatch, accepts an identical settlement repeat, keeps unknown outcomes at the reserved amounts and records over-bound receipts so subsequent reservations fail closed. Retain the selected ledger through process restarts and account or conversation deletion. Reconcile history when switching a shared spending authorization to another store.

## Verification

Keep live AI disabled for local development and use mocked providers for regression tests. Enable live requests only for a reviewed environment with an explicit request, token and spending allowance. Keep the configured ledger across service restarts. [Guide and AI contract](guide-ai-contract.md) · [Production runbook](production-deployment.md)
