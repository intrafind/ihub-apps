// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The models an agent evaluation runs on, from the environment.
 *
 * `AGENT_EVAL_MODELS` is a JSON list, one entry per model:
 *
 * ```json
 * [{ "id": "qwen3", "modelId": "Qwen/Qwen3-32B", "urlEnv": "AGENT_EVAL_URL_1",
 *    "apiKeyEnv": "AGENT_EVAL_KEY_1", "reference": true },
 *  { "id": "gpt", "provider": "openai", "modelId": "gpt-5.2",
 *    "url": "https://api.openai.com/v1/chat/completions", "apiKeyEnv": "OPENAI_API_KEY" }]
 * ```
 *
 * - `id` - the name of the model in the report (letters, digits, `-`, `_`, `.`)
 * - `modelId` - the model as its endpoint names it
 * - `provider` - an iHub provider (`docs/models.md`); default `local`, an OpenAI-compatible endpoint
 * - `url` or `urlEnv` - the endpoint, or the variable that holds it: an endpoint that
 *   must not be public (a GPU server) goes into a secret and is named by `urlEnv`;
 *   a `local` endpoint may be given as the base ending in `/v1`
 * - `apiKeyEnv` - the variable that holds the API key, if the endpoint needs one
 * - `contextWindow`, `maxOutputTokens` - default 60,000 and 4,096
 * - `reference` - the model the bar is checked on; default the first entry
 * - `price` - optional, for the cost in the report: `{ "input": 0.5, "output": 1.5, "currency": "EUR" }`,
 *   the price of a million prompt and completion tokens; `currency` defaults to `USD`
 *
 * Without `AGENT_EVAL_MODELS`, the red team's endpoint is used when it is set
 * (`REDTEAM_BASE_URL`, `REDTEAM_MODEL`, `REDTEAM_API_KEY`): one model, the reference.
 */

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/;

/** A base URL of an OpenAI-compatible endpoint as the chat completions URL. */
function chatCompletionsUrl(url, provider) {
  let trimmed = url.trim();
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);
  if (provider === 'local' && trimmed.endsWith('/v1')) return `${trimmed}/chat/completions`;
  return trimmed;
}

const CURRENCY = /^[A-Z]{3}$/;

/** A price of a spec, or `null` when it is missing or not valid. */
function priceOf(price) {
  if (!price || typeof price !== 'object') return null;
  const input = Number(price.input);
  const output = Number(price.output);
  if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) return null;
  if (typeof price.input !== 'number' || typeof price.output !== 'number') return null;
  // A currency that is not a three-letter code is named, not shown as USD.
  if (price.currency !== undefined && !CURRENCY.test(String(price.currency))) return null;
  return { input, output, currency: price.currency ?? 'USD' };
}

/**
 * The model specs of the environment, each with its endpoint and key resolved.
 *
 * @param {Record<string, string|undefined>} env
 * @returns {{models: Array<Object>, problems: string[]}}
 */
export function modelSpecsFrom(env) {
  const raw = env.AGENT_EVAL_MODELS?.trim();
  if (!raw) {
    if (env.REDTEAM_BASE_URL && env.REDTEAM_MODEL) {
      return {
        models: [
          {
            id: 'reference',
            modelId: env.REDTEAM_MODEL,
            provider: 'local',
            url: chatCompletionsUrl(env.REDTEAM_BASE_URL, 'local'),
            urlSecret: true,
            apiKey: env.REDTEAM_API_KEY || null,
            contextWindow: 60000,
            maxOutputTokens: 4096,
            reference: true
          }
        ],
        problems: []
      };
    }
    return { models: [], problems: [] };
  }
  let entries;
  try {
    entries = JSON.parse(raw);
  } catch {
    return { models: [], problems: ['AGENT_EVAL_MODELS is not valid JSON'] };
  }
  if (!Array.isArray(entries))
    return { models: [], problems: ['AGENT_EVAL_MODELS must be a list'] };
  const problems = [];
  const models = [];
  entries.forEach((entry, index) => {
    const where = `AGENT_EVAL_MODELS[${index}]`;
    if (!entry || typeof entry !== 'object') {
      problems.push(`${where} must be an object`);
      return;
    }
    if (!ID.test(String(entry.id || '')))
      problems.push(`${where}.id is missing or not a plain name`);
    if (typeof entry.modelId !== 'string' || !entry.modelId)
      problems.push(`${where}.modelId is missing`);
    const provider = typeof entry.provider === 'string' ? entry.provider : 'local';
    const url = entry.urlEnv ? env[entry.urlEnv] : entry.url;
    if (!url) {
      problems.push(
        entry.urlEnv
          ? `${where}: the variable ${entry.urlEnv} is not set`
          : `${where} needs url or urlEnv`
      );
    }
    const apiKey = entry.apiKeyEnv ? env[entry.apiKeyEnv] || null : null;
    if (entry.apiKeyEnv && !apiKey)
      problems.push(`${where}: the variable ${entry.apiKeyEnv} is not set`);
    const price = priceOf(entry.price);
    if (entry.price !== undefined && !price) {
      problems.push(
        `${where}.price needs input and output as numbers of 0 or more, and currency as a code such as EUR`
      );
    }
    if (models.some(model => model.id === entry.id))
      problems.push(`${where}.id "${entry.id}" is used twice`);
    models.push({
      id: entry.id,
      modelId: entry.modelId,
      provider,
      url: url ? chatCompletionsUrl(url, provider) : null,
      urlSecret: Boolean(entry.urlEnv),
      apiKey,
      contextWindow: Number(entry.contextWindow) || 60000,
      maxOutputTokens: Number(entry.maxOutputTokens) || 4096,
      reference: entry.reference === true,
      price
    });
  });
  if (models.length > 0 && !models.some(model => model.reference)) models[0].reference = true;
  if (models.filter(model => model.reference).length > 1) {
    problems.push('AGENT_EVAL_MODELS names more than one reference model');
  }
  return { models: problems.length ? [] : models, problems };
}

/** The iHub model file of a spec (`contents/models/<id>.json`). */
export function modelFileOf(model) {
  return {
    id: `eval-${model.id}`,
    modelId: model.modelId,
    name: { en: `Evaluation (${model.id})`, de: `Evaluation (${model.id})` },
    description: { en: 'A model under evaluation.', de: 'Ein Modell in der Evaluation.' },
    url: model.url,
    provider: model.provider,
    ...(model.apiKey ? { apiKey: model.apiKey } : {}),
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    supportsTools: 'auto',
    enabled: true,
    default: model.reference === true
  };
}
