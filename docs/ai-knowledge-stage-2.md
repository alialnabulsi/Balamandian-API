# AI Assistant Stage 2

The backend serves the authenticated API at `/api/v1/ai` on the existing port 3000 workflow. Start it with `npm run dev` from the API repository. Keep `AI_LIVE_ENABLED=false` or omit it for local development without OpenAI calls. Conversations, history, feedback and local replies remain available. Generated academic and Guide-grounded answers require an enabled provider. Guide routing remains independent.

## Private configuration

Set these variables in the private backend `.env` or supply them to the backend process. Live mode requires `OPENAI_API_KEY` and a spending ledger. The default `AI_SPEND_LEDGER_DRIVER=file` requires `AI_SPEND_LEDGER_PATH` to point to an initialized journal in a private, durable directory. `AI_SPEND_LEDGER_DRIVER=postgres` uses the application database after approved migration `0023` and runtime grants. [Hosted configuration](production-deployment.md#durable-ai-spending-on-the-free-stack)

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

Use `gpt-6-luna` at reasoning `none` for the first English and Arabic smoke test. Its standard prices per million tokens are $0.10 input, $0.01 cache read, $0.125 cache write and $0.50 output. The journal reserves all Luna input at the cache-write rate. The alternate `gpt-5.4-mini-2026-03-17` costs $0.75 input, $0.075 cached input and $4.50 output. Each query uses the existing `text-embedding-3-small` profile at $0.02 per million input tokens. Pricing and model access should be checked again before a future live run. [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) · [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [OpenAI API pricing](https://openai.com/api/pricing/)

## Persistence and provider behavior

- The application session scopes private records to their owner. Admission saves the user turn, assistant attempt and request key before any provider work. Retrying the same request key returns its saved generation IDs. Regeneration appends an attempt to the latest turn. History supplies up to four preceding turns and selects the most recent completed attempt for each.
- Stage 1 hybrid retrieval considers a bounded follow-up query and the optional current `contextArticleId`. Instructions, untrusted evidence, bounded history and the current question are distinct in the Responses payload. The model sees source labels assigned by the backend. PostgreSQL stores the canonical Markdown and exact Guide citation revisions. A publication or revision change before commit fails the attempt. Historical citations follow the shared availability rules.
- The response streams `start`, ordered provisional `delta` events, and a saved `done` or `error`. Idle connections receive comment heartbeats. A closed connection, explicit stop, revoked session, deadline or backend shutdown aborts active work. A client that loses the terminal event uses generation status or history. An expired attempt is reconciled when its conversation next admits a request or inspects the generation.
- An incomplete generation uses the existing `failed` state and `AI_PROVIDER_INCOMPLETE` code. The `error` event can include a saved partial `body` for academic answers without Guide evidence. Status and history return the same body. Unverified Guide fragments are excluded from durable history. Completed academic answers can have an empty citation list. The campus-count reply uses fixed links to the official Contact Us page and Climate Action Plan.
- Authentication, input validation, idempotency and quota admission run before provider work. Local checks also reject direct instruction extraction, likely credentials, unauthorized record requests and clear off-topic abuse. Requests that need verified university facts still require supporting Guide evidence, apart from curated official answers. Paid search needs tool charges bounded and reserved in the spending ledger before it can be enabled.
- Responses uses `store: false`, standard processing and zero tools. PostgreSQL records per-user request quotas and token reservations. Each provider call also reserves its conservative bound in the journal before dispatch. Reported usage settles the reservation. An uncertain outcome retains the bound. Both query embedding and answer generation share the journal. Each reservation permits one POST attempt with zero retries. Application charges are grouped by the UTC dispatch date. Stage 1 operator CLI commands have their own authorization and are outside this journal.
- File journal updates use an exclusive lock and a synced append. A missing, corrupt or locked journal blocks dispatch. The PostgreSQL ledger serializes reservations and settlements with a transaction advisory lock. It commits a reservation before dispatch, accepts an identical settlement repeat, keeps unknown outcomes at the reserved amounts and records over-bound receipts so subsequent reservations fail closed. Retain the selected ledger through process restarts and account or conversation deletion. Reconcile history when switching a shared spending authorization to another store.

## Proposed live verification after separate authorization

Use one backend instance and one authenticated application session. The proposed limits are **four OpenAI POST attempts**, **20,064 reserved input tokens**, **1,600 reserved output tokens**, **$0.0025 maximum estimated spend**, **one active generation**, and **zero retries**. Each turn can use one query embedding and one Responses call. At the configured rates the conservative two-turn ceiling is $0.00246128. The actual questions should use less. Keep all indexer commands out of this run.

In PowerShell from the API directory, set the approved limits in the server process and initialize a fresh journal once for that authorization. Choose a private directory owned by your backend user. On restart reuse the same path and skip the creation command.

```powershell
$env:AI_LIVE_ENABLED = 'true'
$env:AI_SPEND_LEDGER_DRIVER = 'file'
$env:AI_GENERATION_MODEL = 'gpt-6-luna'
$env:AI_GENERATION_REASONING = 'none'
$env:AI_GENERATION_INPUT_TOKENS = '6000'
$env:AI_GENERATION_OUTPUT_TOKENS = '800'
$env:AI_GENERATION_DEADLINE_MS = '45000'
$env:AI_GENERATION_CONCURRENCY = '1'
$env:AI_CUMULATIVE_PROVIDER_CALLS = '4'
$env:AI_CUMULATIVE_INPUT_TOKENS = '20064'
$env:AI_CUMULATIVE_OUTPUT_TOKENS = '1600'
$env:AI_CUMULATIVE_SPEND_MICROUSD = '2500'
$env:AI_DAILY_SPEND_MICROUSD = '2500'
$env:AI_SPEND_LEDGER_PATH = Join-Path $env:LOCALAPPDATA 'balamandian-stage2-smoke.spend'
node --input-type=module -e "import { writeFileSync } from 'node:fs'; writeFileSync(process.env.AI_SPEND_LEDGER_PATH, 'BALAMANDIAN_AI_SPEND_V1\n', { flag: 'wx', mode: 0o600 });"
if ($LASTEXITCODE -eq 0) { npm run dev }
```

In a second PowerShell session supply `BALAMANDIAN_SMOKE_SESSION` privately as a valid Balamandian app session token. Run the script once. It aborts after any non-successful turn or missing citation. It checks that the saved result matches `done` and that replay returns the same generation without starting another stream.

```powershell
@'
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const token = process.env.BALAMANDIAN_SMOKE_SESSION;
assert.ok(token, 'A private Balamandian session token is required.');
const base = 'http://127.0.0.1:3000/api/v1/ai/conversations';
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const created = await fetch(base, {
  method: 'POST', headers, body: JSON.stringify({ title: 'Stage 2 verification' }),
  signal: AbortSignal.timeout(5000),
});
assert.equal(created.status, 201);
const conversation = `${base}/${(await created.json()).data.conversationId}`;
for (const question of [
  { text: 'How do I renew a library book that is on loan?', locale: 'en' },
  { text: '\u0648\u0647\u0644 \u064a\u0645\u0643\u0646\u0646\u064a \u062a\u062c\u062f\u064a\u062f\u0647 \u0625\u0630\u0627 \u0643\u0627\u0646 \u0645\u062d\u062c\u0648\u0632\u064b\u0627\u061f', locale: 'ar' },
]) {
  const options = () => ({
    method: 'POST', headers: { ...headers, 'Idempotency-Key': key },
    body: JSON.stringify(question), signal: AbortSignal.timeout(50000),
  });
  const key = randomUUID();
  const started = performance.now();
  const response = await fetch(`${conversation}/messages:stream`, options());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^text\/event-stream/);
  const frames = (await response.text()).split('\n\n')
    .filter((frame) => frame.startsWith('event: '));
  const terminal = frames.at(-1) ?? '';
  assert.match(terminal, /^event: done\n/, terminal);
  const done = JSON.parse(terminal.split('\n')[1].slice(6));
  assert.ok(done.citations.some((citation) => citation.availability === 'current'));
  const saved = await fetch(`${conversation}/generations/${done.generationId}`, {
    headers, signal: AbortSignal.timeout(5000),
  });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).data.body, done.body);
  const replay = await fetch(`${conversation}/messages:stream`, options());
  assert.match(replay.headers.get('content-type') ?? '', /^application\/json/);
  assert.equal((await replay.json()).data.generationId, done.generationId);
  console.log(JSON.stringify({ question, elapsedMs: Math.round(performance.now() - started), done }));
}
'@ | node --input-type=module -
```

Review both answers against the official library borrowing source. In particular, renewal requires the item to be current and unreserved. Stop the backend, inspect the private journal and compare reservations and settlements with the saved generation usage. Report attempts, actual tokens where available, estimated spend, and any uncertain outcomes.

## Flutter testing and live verification status

For Flutter development with a mocked contract, leave the API's `AI_LIVE_ENABLED` unset or `false`. For a separately authorized live Flutter run, reuse the PowerShell server configuration above with the authorized cumulative request, token and USD limits. Start the API on port 3000, point Flutter at the existing Balamandian API base, and sign in with a test account using its normal application session. The OpenAI key stays in the backend `.env`. Keep the journal for the full authorization, including across server restarts. When finished, stop that backend process and remove its temporary `AI_*` overrides or set `AI_LIVE_ENABLED=false` before restarting.

The controlled Stage 2 run on November 28, 2026 verified `gpt-6-luna`, 1,536-dimensional `text-embedding-3-small` query vectors, authenticated streaming, persistence, and settlement across two English transcript turns. The second turn carried the transcript context forward and asserted that the standard request form applied after graduation. The Guide evidence covers the general request route. The four-call journal was retained and the live test process was stopped.

Prompt `bala-guide-v2` requires evidence for both the institutional claim and its applicability. It gives the model the official source label for referrals and directs it to answer the supported portion while identifying what the Guide cannot confirm. Past assistant replies remain available for conversational context. The backend checks citation identity and publication state. Claim scope remains a model behavior and must be assessed against the cited text.

## December 3 demonstration model

The `bala-guide-v2` live comparison used `AI_GENERATION_MODEL=gpt-6.1-terra` with `AI_GENERATION_REASONING=medium`. Terra qualified the graduation follow-up and cited the general Registrar procedure. It also answered a library renewal question with both conditions intact. The two responses completed in 4.75 and 2.10 seconds. This was a two-question English sample.

Under standard short-context pricing, Terra costs $1 input, $0.05 cached input, $1.25 for default 30-minute cache writes and $5 output per million tokens. Billed output includes reasoning. The journal reserves input at the cache-write rate and output at the standard rate. Keep five turns per minute and set `AI_REQUESTS_PER_DAY` to the authorized daily per-user limit, up to 150. The journal's cumulative ceilings include all historical entries, so calculate any additional authorized allowance against the same journal. Keep live mode opt-in for the demo backend process. [OpenAI model and pricing](https://developers.openai.com/api/docs/models/gpt-6.1-terra)

## Proposed grounding regression after separate authorization

In an isolated test conversation, save a mocked answer to “How can I request an official transcript from the University of Balamand?” using the current Registrar citation. Then submit only “What if I need it after graduation?” to the live provider on the same conversation. Check that the answer cites the general Registrar request route, explicitly limits what the Guide establishes about graduates, and directs the student to the Registrar. Review the canonical `done` body against the published article. Stop after the first result or provider failure.

Use the model and setup above with a separate journal for the new authorization. Set `AI_GENERATION_CONCURRENCY=1`, `AI_GENERATION_INPUT_TOKENS=6000`, `AI_GENERATION_OUTPUT_TOKENS=512`, `AI_CUMULATIVE_PROVIDER_CALLS=2`, `AI_CUMULATIVE_INPUT_TOKENS=10032`, `AI_CUMULATIVE_OUTPUT_TOKENS=512`, and set both spending ceilings to `1100` microdollars. Allow one query embedding and one Responses call with zero retries. The conservative bound is $0.00108664 at the documented rates, within the proposed **$0.0011** ceiling.
