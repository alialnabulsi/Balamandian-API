# AI Assistant knowledge indexing and retrieval

Stage 1 is an internal backend service and an operator CLI. The publication and source contracts are defined in the [Guide and AI foundation contract](guide-ai-contract.md). The CLI uses the existing Balamandian PostgreSQL connection, migration `0021`, and the profile `openai-text-embedding-3-small-1536`. Existing API startup is independent of the CLI and OpenAI configuration.

## Local commands

From the API root with the existing ignored `.env` and an already migrated and seeded database, run the following.

```powershell
npm run ai:index
npm run ai:status
npm run ai:evaluate
```

The default index command prepares complete lexical chunk sets and copies any existing matching vectors from the selected profile. It leaves work pending if vectors are missing. The status command reads current articles and reports `pending`, `indexing`, `expired-lease`, `ready` and `failed` work, with chunk and embedding counts, attempt counts, and retry or lease timestamps. Local evaluation uses PostgreSQL lexical retrieval. All three commands work without an OpenAI key or outbound requests by default.

Put `OPENAI_API_KEY` only in the private backend environment when live calls have been approved. The OpenAI adapter sends batches to the fixed HTTPS `/v1/embeddings` endpoint using the model and dimensions read from the verified profile. It validates response ordering, dimensions, and finite nonzero float32 vectors. It uses per-request deadlines, caller cancellation, bounded retries, and backoff with jitter. Longer `Retry-After` responses defer jobs. Invalid credentials, quota and bad input require operator correction. Error output uses application codes. [OpenAI embedding reference](https://developers.openai.com/api/reference/resources/embeddings/methods/create) · [OpenAI retry guidance](https://developers.openai.com/api/docs/guides/rate-limits)

| Private environment variable | Default                          | Valid range |
| ---------------------------- | -------------------------------- | ----------- |
| `AI_EMBEDDING_BATCH_SIZE`    | `16` inputs                      | `1`–`64`    |
| `AI_EMBEDDING_CONCURRENCY`   | `2` jobs and provider batches    | `1`–`8`     |
| `AI_EMBEDDING_TIMEOUT_MS`    | `15000` milliseconds per request | `1`–`30000` |
| `AI_EMBEDDING_MAX_RETRIES`   | `2` additional attempts          | `0`–`3`     |

After explicit spend authorization, the smallest live smoke check is to index one article and send one evaluation query against it. The command uses an ID from the existing manifest.

```powershell
$guideManifest = Get-Content -Raw -Encoding UTF8 data/guide/manifest.json | ConvertFrom-Json
$registrarArticle = $guideManifest.articles | Where-Object { $_.slug -eq 'registrar-services' }
npm run ai:index -- --live "--article=$($registrarArticle.id)"
npm run ai:evaluate -- --live --case=transcript-release
npm run ai:status
```

For an approved full live run, omit the article and case filters. Use `npm run ai:index -- --live --retry-failed` after correcting a permanent failure. Provider-scheduled retry times still apply. Ctrl+C cancels in-flight requests and leaves committed batches available to the next run.

## Chunking and indexing

`markdown-sections-v1` walks Markdown headings, including Setext headings, and retains paragraph, list, fenced block and table text in source order. It groups blocks under the same heading path. The target is approximately 420 estimated tokens including context. Short sections stay short. The estimate is `ceil(UTF-8 bytes / 4)`, which allocates more room for multibyte Arabic text. Oversized text splits at lines, sentence boundaries or whitespace where possible, with a Unicode code-point fallback. Large Markdown tables repeat their header when split between rows. In the same section, a short preceding paragraph can overlap the next chunk up to 55 estimated tokens.

`body` is stored Markdown content. `heading_path` is persisted separately. `content_hash` is SHA-256 of the stored body. The exact embedding input is the article title and joined heading path, followed by a blank line and the stored body. The context prefix is capped at 480 UTF‑8 bytes. `input_hash` is SHA-256 of that complete input. A change to chunk or input construction requires a new chunker version.

The indexer discovers work from `guide_published_article`. It locks the article row briefly, verifies the current revision, checks the existing job lease, and writes any missing members of the complete deterministic chunk set in one transaction. A conflicting stored chunk set is flagged for review. The next phase copies matching profile and input hashes before requesting remaining vectors. Each successful batch commits independently. The job is marked ready after all expected vectors have been checked. Before request dispatch and database writes, it checks current publication and the live lease token. No connection is held while waiting for the provider. Interrupted or expired leases are recoverable on a later command. Old revisions and vectors are retained for reuse and remain outside current retrieval. [PostgreSQL locking](https://www.postgresql.org/docs/18/sql-select.html#SQL-FOR-UPDATE-SHARE) · [node-postgres transactions](https://node-postgres.com/features/transactions)

## Retrieval and evaluation

`KnowledgeRetrieval` returns lexical, semantic, and fused evidence as well as embedding status and latency. Candidates come from `ai_current_article_chunk` for the selected chunker version. Semantic candidates use exact cosine distance in the selected profile, with a configurable cutoff of `0.55` by default. Before fusion, candidates must also be within `0.12` cosine distance of the closest qualifying chunk. Lexical ranking uses PostgreSQL English and Arabic full-text configurations, normalized script-specific terms, minimum term overlap for looser matches, and article metadata for title, summary, tags and source-name initials. Common Arabic question and connective words count toward strict matching and are excluded from relaxed overlap. Complete chunk sets are searchable during embedding outages and partial indexing. [pgvector exact search](https://github.com/pgvector/pgvector#indexing) · [PostgreSQL text search](https://www.postgresql.org/docs/18/textsearch-controls.html)

Reciprocal rank fusion uses `k=60` and up to 20 candidates per channel by default. The selector deduplicates content, gives distinct relevant articles the first pass, and applies a small boost to a matching article context. Defaults are five evidence items, two per article, and a total of 1,800 estimated tokens. An unrelated context article cannot create a candidate. Evidence includes stable chunk and revision identities, title, heading, body and source keys and references from that exact revision. Fusion scores and distances order evidence. They carry no factual confidence guarantee. Lexical matching has no general typo correction, translation or arbitrary acronym expansion. Mixed-script single-channel matches depend on the available terms and the underlying article language.

The [evaluation fixture](../test/fixtures/ai-retrieval-evaluation.json) defines 13 cases and expected starter article slugs. Results report article-level hit rates and MRR for supported cases, coverage of all expected articles at rank five, and empty-result counts for unsupported cases. Timings report p50 and p95 SQL round-trip, successful query embedding and end-to-end retrieval. The focused PostgreSQL test uses a deterministic hashed-word provider to exercise ranking and persistence. Its semantic metrics measure that synthetic provider and supply no estimate of live OpenAI retrieval quality.

```powershell
npm run check
npm run build
node --env-file-if-exists=.env --test --test-concurrency=1 test/ai-knowledge.test.js test/integration/ai-knowledge-stage1.test.js
```
