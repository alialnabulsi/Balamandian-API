import type { Pool } from 'pg';
import {
  OpenAiEmbeddings,
  readEmbeddingOptions,
} from '../../integrations/openai/embeddings.js';
import {
  OpenAiResponses,
  singleOpenAiPost,
} from '../../integrations/openai/response-stream.js';
import { readChatConfig } from './chat-config.js';
import { ChatRepository } from './chat-repository.js';
import { createChatRouter } from './chat-routes.js';
import { ChatService, type ChatProviders } from './chat-service.js';
import { KnowledgeRetrievalRepository } from './knowledge-retrieval.repository.js';
import { KnowledgeRetrieval } from './knowledge-retrieval.service.js';
import { initialEmbeddingProfile } from './knowledge.types.js';
import { SpendJournal } from './spend-journal.js';
import { PostgresSpendLedger } from './postgres-spend-ledger.js';

export function composeChat(pool: Pool) {
  let config;
  let providers: ChatProviders | undefined;
  try {
    config = readChatConfig();
    if (config.live) {
      const options = readEmbeddingOptions();
      providers = {
        embedding: new OpenAiEmbeddings(
          initialEmbeddingProfile,
          {
            ...options,
            concurrency: config.concurrency,
            maxRetries: 0,
            batchSize: 1,
          },
          singleOpenAiPost,
        ),
        responses: new OpenAiResponses(config.live.apiKey),
        budget:
          config.live.ledger.driver === 'postgres'
            ? new PostgresSpendLedger(pool, config)
            : new SpendJournal(config.live.ledger.path, config),
      };
    }
  } catch {
    console.error(
      'AI live configuration is invalid. Paid assistant calls are disabled.',
    );
    config = readChatConfig({});
  }
  const knowledge = new KnowledgeRetrievalRepository(pool);
  const service = new ChatService(
    new ChatRepository(pool, config),
    config,
    (provider) =>
      new KnowledgeRetrieval(knowledge, initialEmbeddingProfile, provider),
    providers,
  );
  return {
    router: createChatRouter(service),
    shutdown: () => service.shutdown(),
  };
}
