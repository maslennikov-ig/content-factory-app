import type { AiConfig } from '../openai/ai.provider.config';
import { modelFor } from '../openai/ai.roles';
import { ChatOpenAI } from '@langchain/openai';
import { currentUsageLedger, readUsage } from '../openai/ai.text-chain';

const ROUTER = 'https://openrouter.ai/api/v1';
const DIRECT = 'https://api.openai.com/v1';

/** No aliases, free-form suffixes, custom endpoints or operator fallback chains.
 * The only permitted downstream processor in this flow is OpenAI. */
export function youtubeAiRecipient(config: AiConfig): string {
  if (!config.apiKey) return '';
  const model = modelFor('draft', config);
  const base = config.baseUrl?.replace(/\/$/, '');
  if (config.provider === 'openrouter' && base === ROUTER &&
      /^openai\/(?:gpt-|o[134])[a-zA-Z0-9._-]+$/.test(model)) return 'OpenRouter → OpenAI';
  if (config.provider === 'openai' && (!base || base === DIRECT) &&
      /^(?:gpt-|o[134])[a-zA-Z0-9._-]+$/.test(model)) return 'OpenAI';
  return '';
}

export function youtubeDraftModel(config: AiConfig) {
  if (!youtubeAiRecipient(config)) throw new Error('YouTube processor unavailable');
  const routed = config.provider === 'openrouter';
  const baseURL = routed ? ROUTER : DIRECT;
  return new ChatOpenAI({
    apiKey: config.apiKey, model: modelFor('draft', config), maxRetries: 0,
    timeout: 60_000, useResponsesApi: false,
    configuration: {
      baseURL,
      // Do not follow a gateway redirect or send the body to an alternate endpoint.
      fetch: async (target, options) => {
        if (String(target) !== baseURL + '/chat/completions') throw new Error('Unexpected YouTube processor route');
        const ledger = currentUsageLedger();
        const attempt = { number: 1, model: modelFor('draft', config), flex: false, timeoutMs: 60_000 };
        try {
          const response = await fetch(target, { ...options, redirect: 'error' });
          if (ledger) {
            try {
              const payload = await response.clone().json() as Record<string, unknown>;
              ledger.record({ ...readUsage(payload, attempt), ...(!response.ok ? { failed: true, possiblyBilled: true } : {}) });
            } catch {
              if (!response.ok) ledger.record({ attempt: 1, model: attempt.model, failed: true, possiblyBilled: true });
            }
          }
          return response;
        } catch (error) {
          ledger?.record({ attempt: 1, model: attempt.model, failed: true, possiblyBilled: true });
          throw error;
        }
      },
    },
    modelKwargs: {
      store: false,
      ...(routed ? { provider: {
        only: ['openai'], allow_fallbacks: false, data_collection: 'deny', zdr: true,
      } } : {}),
    },
  });
}
