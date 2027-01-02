// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  DEFAULT_MODEL_SUB_AGENT_SETTING,
  modelSubAgentSettingOf
} from '../../../../../shared/delegationLevels.js';
import { useState, useEffect, useMemo } from 'react';
import { withoutDroppedParts } from '../utils/modelPayload';
import { useTranslation } from 'react-i18next';
import { DEFAULT_LANGUAGE, getLocalizedContent } from '../../../utils/localizeContent';
import DynamicLanguageEditor from '../../../shared/components/DynamicLanguageEditor';
import { isFieldRequired } from '../../../utils/schemaValidation';
import {
  FIELD_KEYS,
  fieldErrorAttributes,
  fieldErrorId,
  isBlank,
  schemaFieldErrors
} from '../utils/fieldErrors';
import useAdminFormErrors from '../hooks/useAdminFormErrors';
import Icon from '../../../shared/components/Icon';
import { getAdminApiErrorMessage, makeAdminApiCall } from '../../../api/adminApi';
import AdminFormErrorFrame from './AdminFormErrorFrame';
import RequiredMark from './RequiredMark';
import ApiKeyStatusBadge from './ApiKeyStatusBadge';
import useApiKeyStatus from '../hooks/useApiKeyStatus';
import TtsVoicesPanel, { TTS_LANGUAGES, languageName } from './tts/TtsVoicesPanel';
import {
  isPromptCachingEnabled,
  supportsPromptCaching
} from '../../../../../shared/promptCaching.js';
import { DEFAULT_MAX_OUTPUT_TOKENS } from '../../../../../shared/outputTokens.js';
import { MAX_FILE_TOKENS_MIN, MODEL_ID_PATTERN } from '../../../../../shared/validationPatterns.js';
import {
  findModelProvider,
  isCustomLlmProvider,
  providerEnvKeyName,
  supportsModelSync
} from '../../../../../shared/llmProviders.js';
import { apiTypeLabel } from '../utils/modelImport';
import {
  decidesSearchFirst,
  TOOL_SUPPORT,
  TOOL_SUPPORT_VALUES
} from '../../../../../shared/modelCapabilities.js';
import EuAiActStateNote from './euAiAct/EuAiActStateNote';
import GatewaySyncDialog from './GatewaySyncDialog';
import ModelHintSection from './ModelHintSection';
import EntityModelSettings from './models/EntityModelSettings';
import {
  ENTITY_PROVIDERS,
  PRESIDIO_DEFAULT_KINDS
} from '../../../../../shared/guardrails/entityModels.js';
import { CHECKBOX_CLASS, INPUT_CLASS, MONO_INPUT_CLASS } from './formStyles';
import { urlForProvider } from '../utils/modelEndpointUrl';
import { canHaveEndpoints, endpointErrors, endpointLabels } from '../utils/modelEndpoints';
import { hasEndpoints, modelUrl } from '../../../../../shared/modelEndpoints.js';
import ModelEndpointsField from './ModelEndpointsField';

/** English fallbacks for the tool calling dropdown (`admin.models.toolSupport.*`). */
const TOOL_SUPPORT_LABELS = {
  [TOOL_SUPPORT.NONE]: 'No tools',
  [TOOL_SUPPORT.AUTO]: 'Tools - the model decides',
  [TOOL_SUPPORT.REQUIRED]: 'Tools - a tool call can be required'
};

/**
 * Editor for a JSON-typed provider config field. Keeps the raw textarea contents in
 * local state so admins can type intermediate (invalid) JSON without those characters
 * being persisted into `model.config`. The parent only ever receives the parsed
 * object/null when the input is valid; while invalid, `model.config[field.key]` keeps
 * its previous value and an inline error is shown.
 */
function JsonConfigField({ id, value, onChange, className }) {
  const { t } = useTranslation();
  const initialDraft = useMemo(() => {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return '';
    }
  }, [value]);

  const [draft, setDraft] = useState(initialDraft);
  const [error, setError] = useState(null);

  // Keep local draft in sync when the upstream value changes from elsewhere
  // (model load, programmatic reset, switching providers).
  useEffect(() => {
    setDraft(initialDraft);
    setError(null);
  }, [initialDraft]);

  const handleChange = e => {
    const raw = e.target.value;
    setDraft(raw);
    if (!raw.trim()) {
      setError(null);
      onChange(null);
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      setError(null);
      onChange(parsed);
    } catch (err) {
      setError(getAdminApiErrorMessage(err));
      // Intentionally do NOT call onChange — keep last valid value in model.config.
    }
  };

  return (
    <>
      <textarea
        id={id}
        rows={3}
        value={draft}
        onChange={handleChange}
        aria-invalid={!!error}
        className={className}
      />
      {error && (
        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
          {t('admin.models.errors.invalidJson', 'Invalid JSON')}: {error}
        </p>
      )}
    </>
  );
}

/**
 * Generate list of environment variable names that can be used for a model's API key
 * Based on the priority system in server/utils.js getApiKeyForModel()
 * @param {Object} model - The model configuration
 * @returns {Array<string>} List of environment variable names in priority order
 */
// Mistral's preset voices (GET /v1/audio/voices), offered as suggestions for
// a Mistral TTS model. Any other voice id saved in the account works too.
const MISTRAL_PRESET_VOICES = [
  'en_paul_neutral',
  'en_paul_cheerful',
  'en_paul_confident',
  'en_paul_happy',
  'en_paul_excited',
  'gb_jane_neutral',
  'gb_jane_confident',
  'gb_jane_curious',
  'gb_oliver_neutral',
  'gb_oliver_cheerful',
  'gb_oliver_confident',
  'fr_marie_neutral',
  'fr_marie_happy',
  'fr_marie_curious'
];

// The prebuilt voices of Google's Gemini TTS models. They are multilingual:
// the language is detected from the text.
const GOOGLE_PRESET_VOICES = [
  'Kore',
  'Puck',
  'Charon',
  'Zephyr',
  'Fenrir',
  'Leda',
  'Orus',
  'Aoede',
  'Callirrhoe',
  'Autonoe',
  'Enceladus',
  'Iapetus',
  'Umbriel',
  'Algieba',
  'Despina',
  'Erinome',
  'Algenib',
  'Rasalgethi',
  'Laomedeia',
  'Achernar',
  'Alnilam',
  'Schedar',
  'Gacrux',
  'Pulcherrima',
  'Achird',
  'Zubenelgenubi',
  'Vindemiatrix',
  'Sadachbia',
  'Sadaltager',
  'Sulafat'
];

/** Preset voices offered as suggestions, by TTS provider. */
const TTS_PRESET_VOICES = { mistral: MISTRAL_PRESET_VOICES, google: GOOGLE_PRESET_VOICES };

const getEnvironmentVariableNames = model => {
  if (!model || !model.id || !model.provider) {
    return [];
  }

  const envVars = [];

  // Priority 1: Model-specific environment variable
  // e.g., GPT_4_AZURE1_API_KEY for model id "gpt-4-azure1"
  const modelSpecificVar = `${model.id.toUpperCase().replaceAll('-', '_')}_API_KEY`;
  envVars.push(modelSpecificVar);

  // Priority 2: Provider-specific environment variable. A model linked to a
  // custom provider reads only that provider's variable (see server/utils.js).
  if (model.providerId && model.providerId !== model.provider) {
    envVars.push(providerEnvKeyName(model.providerId));
    return envVars;
  }
  const providerMap = {
    openai: 'OPENAI_API_KEY',
    'openai-responses': 'OPENAI_API_KEY',
    anthropic: 'ANTHROPIC_API_KEY',
    mistral: 'MISTRAL_API_KEY',
    google: 'GOOGLE_API_KEY',
    // Gemini transcription models reuse the same Google key as the chat models.
    'google-live': 'GOOGLE_API_KEY',
    'google-transcribe': 'GOOGLE_API_KEY',
    local: 'LOCAL_API_KEY'
    // Note: iAssistant uses JWT tokens (not static API keys), handled below
  };

  // Providers with no provider-wide key: a self-hosted realtime endpoint is
  // per-model (and often needs no auth at all), and iAssistant uses JWTs.
  const noProviderWideKey = ['iassistant', 'iassistant-conversation', 'vllm-realtime'];

  const providerVar = providerMap[model.provider];
  if (providerVar) {
    // Known provider - show its env var
    envVars.push(providerVar);
  } else if (!noProviderWideKey.includes(model.provider)) {
    // Unknown provider - show generic pattern and default fallback
    envVars.push(`${model.provider.toUpperCase()}_API_KEY`);
    envVars.push('DEFAULT_API_KEY');
  }
  // For iAssistant, don't add any more variables since it uses JWT tokens

  return envVars;
};

// A number being typed: "", "0.", "-1", ".5" and so on.
const NUMERIC_DRAFT = /^-?\d*\.?\d*$/;

/**
 * One optional sampling input (temperature, top P, top K). An empty value means
 * "not set": nothing is sent and the provider default applies.
 */
function SamplingField({ id, label, value, error, placeholder, onChange, bounds }) {
  return (
    <div className="col-span-6 sm:col-span-2">
      <label htmlFor={id} className="block text-sm font-medium text-gray-700 dark:text-gray-300">
        {label}
      </label>
      <input
        type="number"
        name={id}
        id={id}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        className={`${INPUT_CLASS} mt-1 block ${
          error ? 'border-red-500 dark:border-red-400 text-red-900' : ''
        }`}
        {...bounds}
      />
      {error && <p className="mt-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

const NO_IDS = Object.freeze([]);

/** The model fields with texts of their own, by schema rule (`fieldErrors.js`). */
const MODEL_FIELD_RULES = Object.freeze({
  id: { empty: FIELD_KEYS.idRequired, pattern: FIELD_KEYS.idFormat },
  modelId: { empty: FIELD_KEYS.modelIdRequired },
  name: { empty: FIELD_KEYS.nameRequired },
  description: { empty: FIELD_KEYS.descriptionRequired },
  provider: { empty: FIELD_KEYS.providerRequired },
  url: { empty: FIELD_KEYS.urlRequired }
});

/**
 * Every problem of a model, in the admin's language, by field path.
 *
 * Besides the schema: the API URL is required wherever the form shows it
 * (every provider but Bedrock, which builds its own endpoint), and the ID of a
 * new model must not be taken.
 *
 * @param {Object} model - The model as the form holds it.
 * @param {Object|null} schema - The model JSON schema; without it only the ID,
 *   name and URL are checked.
 * @param {function} t - The translation function.
 * @param {Object} options
 * @param {boolean} options.isNewModel
 * @param {string[]} options.takenIds - IDs of the existing models.
 * @returns {Object<string, string>}
 */
export function modelFieldErrors(formModel, schema, t, { isNewModel, takenIds }) {
  // What the save sends: parts it drops (empty hint languages, voices without
  // an ID, a leftover tts block) do not block it.
  const model = withoutDroppedParts(formModel);
  const errors = schema
    ? schemaFieldErrors(model, schema, t, {
        rules: MODEL_FIELD_RULES,
        localizedFields: ['name', 'description']
      })
    : {};
  if (!schema) {
    if (isBlank(model.id)) errors.id = t(FIELD_KEYS.idRequired);
    if (!Object.values(model.name || {}).some(text => !isBlank(text))) {
      errors.name = t(FIELD_KEYS.nameRequired);
    }
  }
  // Bedrock builds its URL; an entity model whose files run in iHub has none.
  const needsUrl =
    model.provider !== 'bedrock' && !(model.modelType === 'entities' && model.provider === 'onnx');
  if (model.endpoints) {
    Object.assign(errors, endpointErrors(model.endpoints, t));
  } else if (!errors.url && needsUrl && isBlank(model.url)) {
    errors.url = t(FIELD_KEYS.urlRequired);
  }
  // Checked with or without the schema: a model ID with an uppercase letter
  // would load without its defaults.
  if (isNewModel && !errors.id && !MODEL_ID_PATTERN.test(model.id ?? '')) {
    errors.id = t(FIELD_KEYS.idFormat);
  }
  if (isNewModel && !errors.id && takenIds.includes(model.id)) {
    errors.id = t(FIELD_KEYS.idTaken);
  }
  return errors;
}

/** The address, or the addresses, of a model after its provider changed. */
function addressesForProvider(model, provider) {
  if (!hasEndpoints(model)) return { url: urlForProvider(model.url, provider) };
  const endpoints = model.endpoints.map(endpoint => ({
    ...endpoint,
    url: urlForProvider(endpoint.url, provider)
  }));
  return { endpoints };
}

/** Strips trailing slashes with a loop instead of /\/+$/: no backtracking regex. */
function trimTrailingSlashes(path) {
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end -= 1;
  return path.slice(0, end);
}

/**
 * The detection endpoint the server derives for a model marked "vLLM watermark"
 * when no detector URL is set, shown as the placeholder of that field. Mirrors
 * `detectorConfigOf` in `server/services/provenance/watermark/detect.js`:
 *
 * - a chat URL through an iFinder Model Gateway's proxy (`…/v1/gateway/…`) is
 *   detected by that gateway: `<origin><prefix>/v1/gateway/detections/text`;
 * - any other chat URL by the endpoint of the vLLM image next to it:
 *   `<origin><prefix>/watermark/v1/detect`.
 *
 * `<prefix>` is the path before `/v1` (a reverse proxy prefix).
 *
 * @param {string} [chatUrl] - The model URL
 * @returns {string} The derived endpoint, or an example when the URL cannot be parsed
 * @example
 * derivedDetectorUrl('https://gw:9614/ai/v1/gateway/proxy/m/v1/chat/completions');
 * // -> 'https://gw:9614/ai/v1/gateway/detections/text'
 */
function derivedDetectorUrl(chatUrl) {
  let url;
  try {
    url = new URL(chatUrl);
  } catch {
    return 'https://vllm.internal/watermark/v1/detect';
  }
  const gatewayIndex = url.pathname.indexOf('/v1/gateway/');
  if (gatewayIndex >= 0) {
    const prefix = trimTrailingSlashes(url.pathname.slice(0, gatewayIndex));
    return `${url.origin}${prefix}/v1/gateway/detections/text`;
  }
  const index = url.pathname.search(/\/v1(\/|$)/);
  const prefix = trimTrailingSlashes(index >= 0 ? url.pathname.slice(0, index) : '');
  return `${url.origin}${prefix}/watermark/v1/detect`;
}

/**
 * Form-based editor for model configuration
 * @param {Object} props
 * @param {Object} props.value - Model configuration data
 * @param {Function} props.onChange - Callback when data changes
 * @param {Object} [props.errors] - Messages by field from outside the form; always shown
 * @param {boolean} props.isNewModel - Whether this is a new model
 * @param {boolean} [props.showAllErrors] - Show every problem, not only those of touched fields
 *   (after a save attempt)
 * @param {string[]} [props.takenIds] - IDs of the existing models; a new model must not reuse one
 * @param {number} [props.summaryFocusKey] - A new value moves the focus to the error summary
 * @param {boolean} [props.isDirty] - Unsaved edits: the model Sync (which writes the saved model) waits for a save
 * @param {() => Promise<void>} [props.onSynced] - Reloads the saved model after a sync
 * @param {boolean} [props.autoOpenSync] - Open the model Sync when the page opens (link from the EU AI Act page)
 */
function ModelFormEditor({
  value: data,
  onChange,
  onValidationChange,
  errors: serverErrors = {},
  isNewModel = false,
  jsonSchema,
  isDirty = false,
  onSynced,
  autoOpenSync = false,
  showAllErrors = false,
  takenIds = NO_IDS,
  summaryFocusKey = 0
}) {
  const { t, i18n } = useTranslation();
  const { statuses: keyStatuses } = useApiKeyStatus('models');
  // What the server says about the saved key; a model not saved yet has none.
  const keyStatus = isNewModel ? undefined : keyStatuses[data.id];

  // Every problem of the model, in the admin's language. Shown only for the
  // fields the admin has touched, and all of them after a save attempt.
  const allErrors = useMemo(
    () => modelFieldErrors(data, jsonSchema, t, { isNewModel, takenIds }),
    [data, jsonSchema, t, isNewModel, takenIds]
  );
  // What the fields show: the visible problems, and what the page passes in.
  const { errors, controlHandlers } = useAdminFormErrors(allErrors, {
    showAll: showAllErrors,
    extraErrors: serverErrors,
    onValidationChange
  });

  // Adapter-declared provider config schema (e.g. AWS Bedrock region).
  // Drives dynamic field rendering in the Configuration section.
  const [providerSchema, setProviderSchema] = useState(null);
  useEffect(() => {
    let cancelled = false;
    if (!data?.provider) {
      setProviderSchema(null);
      return () => {
        cancelled = true;
      };
    }
    void (async () => {
      try {
        // makeAdminApiCall returns an axios response object: `{ data, status, ... }`,
        // not a fetch Response. Read schema via `response.data`.
        const response = await makeAdminApiCall(
          `/admin/providers/${encodeURIComponent(data.provider)}/schema`
        );
        if (cancelled) return;
        setProviderSchema(response?.data || null);
      } catch {
        if (!cancelled) setProviderSchema(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data?.provider]);

  // Custom LLM providers (e.g. a T-Systems LLM Hub entry) are offered next to
  // the API types: picking one links the model to it and takes its API type.
  const [customProviders, setCustomProviders] = useState([]);
  const [allProviders, setAllProviders] = useState([]);
  const [syncOpen, setSyncOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await makeAdminApiCall('/admin/providers');
        if (cancelled) return;
        const list = Array.isArray(response?.data?.items) ? response.data.items : [];
        setAllProviders(list);
        setCustomProviders(list.filter(isCustomLlmProvider));
      } catch {
        if (!cancelled) {
          setAllProviders([]);
          setCustomProviders([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const linkedProvider = data.providerId
    ? customProviders.find(p => p.id === data.providerId)
    : null;
  // "Sync with provider": the provider's own sync (a gateway, Google, Anthropic) scoped to this
  // model. It reads and writes the saved model, so a new model has nothing to sync.
  const syncProvider = isNewModel ? undefined : findModelProvider(data, allProviders);
  const canSync = Boolean(syncProvider) && supportsModelSync(syncProvider);
  // Opened by the button, or on arrival from the EU AI Act page (`?sync=1`) until closed once.
  const [syncDismissed, setSyncDismissed] = useState(false);
  const syncVisible = canSync && (syncOpen || (autoOpenSync && !syncDismissed && !isDirty));

  const handleProviderSelect = e => {
    const value = e.target.value;
    // An entity provider is never a custom LLM provider, even one saved with the same id.
    const custom =
      isEntities && ENTITY_PROVIDERS.includes(value)
        ? null
        : customProviders.find(p => p.id === value);
    // The URL's endpoint follows the API (`…/chat/completions` ↔ `…/responses`, #3974).
    if (custom) {
      onChange({
        ...data,
        providerId: custom.id,
        provider: custom.apiType,
        ...addressesForProvider(data, custom.apiType)
      });
      return;
    }
    const { providerId: _unlinked, ...rest } = data;
    const next = { ...rest, provider: value, ...addressesForProvider(data, value) };
    // An analyzer names its entity types itself: start from those for names and places.
    if (value === 'presidio' && !Object.keys(data.entities?.kinds || {}).length) {
      next.entities = { ...data.entities, kinds: { ...PRESIDIO_DEFAULT_KINDS } };
    }
    onChange(next);
  };

  const handleChange = (field, value) => {
    onChange({ ...data, [field]: value });
  };

  const handleConfigChange = (key, value) => {
    onChange({
      ...data,
      config: { ...data.config, [key]: value }
    });
  };

  // `thinking` is an optional nested object and the schema is strict, so an
  // empty `{}` would fail validation: turning reasoning off drops the key
  // entirely rather than leaving `{ enabled: false }` behind.
  // vLLM reasoning token budget: opt-in, and a budget number implies it.
  const tokenBudgetOn =
    data.thinking?.tokenBudget === true ||
    (data.thinking?.budgetTokens !== undefined && data.thinking?.budgetTokens !== '');
  const handleTokenBudgetToggle = on => {
    const { tokenBudget: _flag, budgetTokens: _budget, ...rest } = data.thinking || {};
    onChange({ ...data, thinking: on ? { ...rest, tokenBudget: true } : rest });
  };
  // Emptying the number keeps the budget on (taken from the level again).
  const handleBudgetTokensChange = value => {
    const { budgetTokens: _old, ...rest } = data.thinking || {};
    onChange({
      ...data,
      thinking: { ...rest, tokenBudget: true, ...(value === '' ? {} : { budgetTokens: value }) }
    });
  };

  const handleThinkingChange = (key, value) => {
    const next = { ...data.thinking, [key]: value };
    if (key === 'enabled' && !value) {
      const { thinking: _dropped, ...rest } = data;
      onChange(rest);
      return;
    }
    if (value === '' || value === null || value === undefined) delete next[key];
    onChange({ ...data, thinking: next });
  };

  // `sampling` is an optional nested object and the schema is strict, so an
  // emptied field drops its key and the last one going drops `sampling` itself:
  // an empty `{}` would be saved as an override that overrides nothing. Values
  // stay as typed (strings) here and become numbers when the model is saved.
  // The inputs are `type="number"`, so only a draft that can be a number
  // (digits, a sign, a decimal point) is kept; anything else is not stored.
  const handleSamplingChange = (key, value) => {
    if (!NUMERIC_DRAFT.test(value)) return;
    const next = { ...data.sampling };
    if (value === '') delete next[key];
    else next[key] = value;
    if (Object.keys(next).length === 0) {
      const { sampling: _dropped, ...rest } = data;
      onChange(rest);
      return;
    }
    onChange({ ...data, sampling: next });
  };

  // Output marking (EU AI Act Art. 50(2)). `ihub` (the vLLM watermark: iHub asks
  // vLLM to mark, the vLLM server holds the key) is offered for vLLM models only
  // (`local`, or `openai` pointed at vLLM); the server rejects it for any other
  // provider. Its only setting is an optional detector URL, which no other value
  // of `by` may carry; a key id is allowed only without `ihub`. Empty optional
  // fields are dropped because the schema is strict about their shape.
  const isVllmProvider = data.provider === 'local' || data.provider === 'openai';
  const handleMarkingChange = (key, value) => {
    const current = data.contentMarking?.text || { by: 'none' };
    let text = key === 'by' ? { by: value } : { ...current, [key]: value };
    if (key === 'by' && value === 'provider') {
      text = { ...current, by: 'provider' };
    }
    if (key === 'by' && value === 'ihub') {
      text = { ...current, by: 'ihub', scheme: 'vllm-gumbel' };
      delete text.statementRef;
    }
    if (text.by === 'ihub') {
      // iHub holds no key, so a key id means nothing here; the server refuses it.
      delete text.keyId;
    } else if (text.by === 'provider') {
      // A detector URL belongs to the vLLM watermark: kept, the model's API key
      // could later go to an address nobody chose for this marking.
      delete text.detectorUrl;
    } else {
      text = { by: text.by };
    }
    for (const optional of ['scheme', 'statementRef', 'detectorUrl']) {
      if (text[optional] === '') delete text[optional];
    }
    onChange({ ...data, contentMarking: { ...data.contentMarking, text } });
  };

  // Image marking (#3328): what the provider embeds in generated images, as the
  // operator declares it. iHub adds no image mark, so only `none` and `provider`
  // exist. `none` drops the member (the default); empty optional fields are
  // dropped because the schema is strict about their shape.
  const handleImageMarkingChange = (key, value) => {
    const { image: current = { by: 'none' }, ...others } = data.contentMarking || {};
    let image = key === 'by' ? { ...current, by: value } : { ...current, [key]: value };
    if (image.by !== 'provider') image = { by: 'none' };
    for (const optional of ['scheme', 'statementRef']) {
      if (image[optional] === '') delete image[optional];
    }
    const contentMarking = image.by === 'none' ? others : { ...others, image };
    if (Object.keys(contentMarking).length === 0) {
      const { contentMarking: _dropped, ...rest } = data;
      onChange(rest);
      return;
    }
    onChange({ ...data, contentMarking });
  };

  const handleInputChange = e => {
    const { name, value, type, checked } = e.target;
    handleChange(name, type === 'checkbox' ? checked : value);
  };

  const isTranscription = data.modelType === 'transcription';
  const isTts = data.modelType === 'tts';
  // An entity model finds names and addresses for guardrails (#4434).
  const isEntities = data.modelType === 'entities';
  // Model files that run in iHub: no URL, no key, no remote model name.
  const runsInIhub = isEntities && data.provider === 'onnx';
  // A model that cannot have several servers any more needs its one URL again.
  const showsEndpoints = hasEndpoints(data) && canHaveEndpoints(data);
  // A Presidio analyzer serves no models by name.
  const isAnalyzer = isEntities && data.provider === 'presidio';
  // Chat-only settings (context window, reasoning, …) mean nothing to a model
  // that turns audio into text or text into audio, or that finds entities.
  const isChat = !isTranscription && !isTts && !isEntities;

  // The type decides the providers: an entity model has its own two.
  const handleModelTypeChange = e => {
    const modelType = e.target.value;
    const next = { ...data, modelType };
    if (modelType === 'entities') {
      if (!ENTITY_PROVIDERS.includes(next.provider)) {
        delete next.providerId;
        next.provider = 'onnx';
      }
      if (!next.entities) next.entities = { kinds: {} };
    } else if (ENTITY_PROVIDERS.includes(next.provider)) {
      next.provider = '';
    }
    onChange(next);
  };

  const handleTtsChange = (key, value) => {
    const next = { ...data.tts };
    if (value === '' || value === null || value === undefined) delete next[key];
    else next[key] = value;
    onChange({ ...data, tts: next });
  };

  // Voices per language (`tts.voices`), in the order the admin added them.
  // Language codes and voice ids are cut down to the characters they can
  // contain before they reach the model data.
  const ttsVoiceEntries = Object.entries(data.tts?.voices || {});
  const setTtsVoices = entries => {
    const next = { ...data.tts };
    if (entries.length) next.voices = Object.fromEntries(entries);
    else delete next.voices;
    onChange({ ...data, tts: next });
  };
  const addTtsVoiceLanguage = () => {
    const used = new Set(ttsVoiceEntries.map(([code]) => code));
    const code = TTS_LANGUAGES.find(language => !used.has(language));
    if (code) setTtsVoices([...ttsVoiceEntries, [code, '']]);
  };
  // From the voices panel: a voice for the whole model, or for one language.
  const handleUseVoice = (voiceId, language) => {
    const id = String(voiceId).replaceAll(/[^\w-]/g, '');
    if (!language) {
      handleTtsChange('voice', id);
      return;
    }
    const code = String(language).replaceAll(/[^a-z]/g, '');
    const exists = ttsVoiceEntries.some(([entry]) => entry === code);
    setTtsVoices(
      exists
        ? ttsVoiceEntries.map(([entry, voice]) => [entry, entry === code ? id : voice])
        : [...ttsVoiceEntries, [code, id]]
    );
  };

  const allProviderOptions = [
    { value: 'openai', label: 'OpenAI' },
    { value: 'openai-responses', label: 'OpenAI (Responses API)' },
    { value: 'anthropic', label: 'Anthropic' },
    { value: 'google', label: 'Google' },
    { value: 'mistral', label: 'Mistral' },
    { value: 'local', label: 'Local' },
    { value: 'iassistant', label: 'iAssistant' },
    { value: 'iassistant-conversation', label: 'iAssistant Conversation' },
    { value: 'bedrock', label: 'AWS Bedrock' },
    { value: 'vllm-realtime', label: 'vLLM Realtime (Transcription)' },
    { value: 'google-live', label: 'Google Gemini Live (Transcription)' },
    { value: 'google-transcribe', label: 'Google Gemini Batch (Transcription)' },
    {
      value: 'onnx',
      label: t('admin.providers.apiTypes.onnx', 'Model files in iHub (ONNX)')
    },
    { value: 'ner-service', label: t('admin.providers.apiTypes.ner-service', 'NER service') },
    {
      value: 'presidio',
      label: t('admin.providers.apiTypes.presidio', 'Presidio analyzer')
    }
  ];
  const providerOptions = allProviderOptions.filter(
    option => ENTITY_PROVIDERS.includes(option.value) === isEntities
  );

  // Memoize environment variables tooltip text for API Key field
  const apiKeyTooltip = useMemo(() => {
    if (!data.id || !data.provider) {
      return null;
    }
    const envVarsList = getEnvironmentVariableNames({
      id: data.id,
      provider: data.provider,
      providerId: data.providerId
    }).join('\n');
    return t(
      'admin.models.hints.apiKeyEnvVars',
      `Environment variables (in priority order):\n${envVarsList}`,
      { envVars: envVarsList }
    );
  }, [data.id, data.provider, data.providerId, t]);

  /**
   * The hint under the API key: where the key comes from when this field is
   * empty, in the order the server looks (`inspectModelApiKey` in
   * server/utils.js): this model's key, its provider's key, the model's
   * environment variable, the provider's environment variable (AI-B23).
   */
  const apiKeyLookupHint = useMemo(() => {
    const [modelEnv, providerEnv] = getEnvironmentVariableNames({
      id: data.id,
      provider: data.provider,
      providerId: data.providerId
    });
    if (data.modelType === 'entities') {
      return t('admin.models.hints.nerServiceApiKey', {
        modelEnv: modelEnv || '<MODEL_ID>_API_KEY',
        defaultValue:
          'Optional. Sent to the NER service as a bearer token. When it is empty, the environment variable {{modelEnv}} is used if it is set. Keys are stored encrypted.'
      });
    }
    return t('admin.models.hints.apiKeyLookupOrder', {
      modelEnv: modelEnv || '<MODEL_ID>_API_KEY',
      providerEnv: providerEnv || '<PROVIDER>_API_KEY',
      defaultValue:
        'Optional. When it is empty the server uses the first key it finds, in this order: this model’s key, the key of its provider, the environment variable {{modelEnv}}, the environment variable {{providerEnv}}. A local server (vLLM, LM Studio, Jan.ai, Ollama) needs no key. Keys are stored encrypted.'
    });
  }, [data.id, data.provider, data.providerId, data.modelType, t]);

  const errorLabels = {
    id: t('admin.models.fields.id', 'Model ID'),
    name: t('admin.models.fields.name', 'Name'),
    description: t('admin.models.fields.description', 'Description'),
    provider: t('admin.models.fields.provider', 'Provider'),
    modelId: t('admin.models.fields.modelId', 'Model'),
    url: t('admin.models.fields.url', 'URL'),
    contextWindow: t('admin.models.fields.contextWindow', 'Context Window'),
    maxOutputTokens: t('admin.models.fields.maxOutputTokens', 'Max Output Tokens'),
    maxFileTokens: t('admin.models.fields.maxFileTokens', 'Longest file (tokens)'),
    'sampling.temperature': t('admin.models.fields.samplingTemperature', 'Temperature'),
    'sampling.topP': t('admin.models.fields.samplingTopP', 'Top P'),
    'sampling.topK': t('admin.models.fields.samplingTopK', 'Top K'),
    ...endpointLabels(data.endpoints, t)
  };

  // Optional sampling overrides; the bounds mirror the model schema. The
  // decimal fields take `step="any"`: the schema allows every value in range,
  // and a fixed step would make the browser refuse to submit the form for a
  // value such as 0.35, even when the edit was to something else.
  const samplingFields = [
    {
      key: 'temperature',
      label: errorLabels['sampling.temperature'],
      min: 0,
      max: 2,
      step: 'any'
    },
    { key: 'topP', label: errorLabels['sampling.topP'], min: 0, max: 1, step: 'any' },
    { key: 'topK', label: errorLabels['sampling.topK'], min: 1, step: 1 }
  ];

  return (
    <>
      <AdminFormErrorFrame
        className="space-y-6"
        errors={errors}
        controlHandlers={controlHandlers}
        showSummary={showAllErrors}
        labels={errorLabels}
        title={t('admin.models.edit.fixErrors', 'Please fix the following errors')}
        focusKey={summaryFocusKey}
      >
        {/* Basic Information */}
        <div className="bg-white dark:bg-gray-800 shadow-sm px-4 py-5 sm:rounded-lg sm:p-6">
          <div className="md:grid md:grid-cols-3 md:gap-6">
            <div className="md:col-span-1">
              <h3 className="text-lg font-medium leading-6 text-gray-900 dark:text-gray-100">
                {t('admin.models.edit.basicInfo')}
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                {t('admin.models.edit.basicInfoDesc', 'Basic information about the model')}
              </p>
            </div>
            <div className="mt-5 md:mt-0 md:col-span-2">
              <div className="grid grid-cols-6 gap-6">
                <div className="col-span-6 sm:col-span-3">
                  <label
                    htmlFor="id"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('admin.models.fields.id')}
                    <RequiredMark />
                  </label>
                  <input
                    type="text"
                    name="id"
                    id="id"
                    value={data.id || ''}
                    onChange={handleInputChange}
                    disabled={!isNewModel}
                    className={`${INPUT_CLASS} mt-1 block ${
                      errors.id
                        ? 'border-red-500 dark:border-red-400 text-red-900 placeholder-red-300'
                        : ''
                    }`}
                    required
                    aria-invalid={errors.id ? true : undefined}
                    aria-describedby={errors.id ? 'id-error' : undefined}
                  />
                  {errors.id && (
                    <p id="id-error" className="mt-2 text-sm text-red-600 dark:text-red-400">
                      {errors.id}
                    </p>
                  )}
                  <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                    {t('admin.models.hints.modelId')}
                  </p>
                </div>

                <div className="col-span-6 sm:col-span-3">
                  <DynamicLanguageEditor
                    label={t('admin.models.fields.name')}
                    name="name"
                    value={data.name || { [DEFAULT_LANGUAGE]: '' }}
                    onChange={value => handleChange('name', value)}
                    required={true}
                    error={errors.name}
                  />
                </div>

                <div className="col-span-6">
                  <DynamicLanguageEditor
                    label={t('admin.models.fields.description')}
                    name="description"
                    value={data.description || { [DEFAULT_LANGUAGE]: '' }}
                    onChange={value => handleChange('description', value)}
                    required={true}
                    type="textarea"
                    error={errors.description}
                  />
                </div>

                <div className="col-span-6 sm:col-span-3">
                  <label
                    htmlFor="modelType"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('admin.models.fields.modelType', 'Model Type')}
                  </label>
                  <select
                    id="modelType"
                    name="modelType"
                    value={data.modelType || 'chat'}
                    onChange={handleModelTypeChange}
                    className="mt-1 block w-full py-2 px-3 border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 rounded-md shadow-xs focus:outline-hidden focus:ring-admin-accent focus:border-admin-accent sm:text-sm"
                  >
                    <option value="chat">{t('admin.models.modelType.chat', 'Chat')}</option>
                    <option value="transcription">
                      {t('admin.models.modelType.transcription', 'Transcription')}
                    </option>
                    <option value="tts">{t('admin.models.modelType.tts', 'Text-to-Speech')}</option>
                    <option value="entities">
                      {t('admin.models.modelType.entities', 'Entity model (guardrails)')}
                    </option>
                  </select>
                  <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                    {t(
                      'admin.models.hints.modelType',
                      'Chat models answer prompts. Transcription models convert audio to text via a realtime endpoint (e.g. Voxtral). Text-to-speech models read chat messages aloud (e.g. Voxtral TTS). Entity models find names and addresses for guardrails.'
                    )}
                  </p>
                </div>

                <div className="col-span-6 sm:col-span-3">
                  <label
                    htmlFor="provider"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                  >
                    {t('admin.models.fields.provider')}
                    <RequiredMark />
                  </label>
                  <select
                    id="provider"
                    {...fieldErrorAttributes('provider', errors.provider)}
                    name="provider"
                    value={data.providerId || data.provider || ''}
                    onChange={handleProviderSelect}
                    className={`mt-1 block w-full py-2 px-3 border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 rounded-md shadow-xs focus:outline-hidden focus:ring-admin-accent focus:border-admin-accent sm:text-sm ${
                      errors.provider ? 'border-red-500 dark:border-red-400 text-red-900' : ''
                    }`}
                    required
                  >
                    <option value="">{t('admin.models.placeholders.selectProvider')}</option>
                    {providerOptions.map(option => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                    {!isEntities && customProviders.length > 0 && (
                      <optgroup
                        label={t('admin.models.fields.customProviders', 'Custom providers')}
                      >
                        {customProviders.map(p => (
                          <option key={p.id} value={p.id}>
                            {getLocalizedContent(p.name) || p.id} ({apiTypeLabel(t, p.apiType)})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {data.providerId && !linkedProvider && (
                      <option value={data.providerId}>{data.providerId}</option>
                    )}
                  </select>
                  {errors.provider && (
                    <p
                      id={fieldErrorId('provider')}
                      className="mt-2 text-sm text-red-600 dark:text-red-400"
                    >
                      {errors.provider}
                    </p>
                  )}
                  {data.providerId && (
                    <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                      {t(
                        'admin.models.hints.linkedProvider',
                        'Uses the API key of the provider "{{provider}}" and its API type ({{apiType}}).',
                        {
                          provider: getLocalizedContent(linkedProvider?.name) || data.providerId,
                          apiType: apiTypeLabel(t, data.provider)
                        }
                      )}
                    </p>
                  )}
                  {canSync && (
                    <div className="mt-3">
                      <button
                        type="button"
                        data-testid="model-sync-button"
                        onClick={() => setSyncOpen(true)}
                        disabled={isDirty}
                        className="inline-flex items-center rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-200 shadow-xs hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Icon name="refresh" className="mr-2 h-4 w-4" />
                        {t('admin.models.sync.button', 'Sync with provider')}
                      </button>
                      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                        {isDirty
                          ? t(
                              'admin.models.sync.saveFirst',
                              'Save your changes first: the sync updates the saved model.'
                            )
                          : t(
                              'admin.models.sync.hint',
                              'Compares this model with what the provider lists now (context window, image input, EU AI Act marking) and offers the differences. Nothing changes until you apply.'
                            )}
                      </p>
                    </div>
                  )}
                </div>

                {!runsInIhub && !isAnalyzer && (
                  <div className="col-span-6 sm:col-span-3">
                    <label
                      htmlFor="modelId"
                      className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      {t('admin.models.fields.modelId')}
                      <RequiredMark />
                    </label>
                    <input
                      type="text"
                      name="modelId"
                      id="modelId"
                      // Required by the form's own check (the save is held until it is filled).
                      aria-required="true"
                      {...fieldErrorAttributes('modelId', errors.modelId)}
                      value={data.modelId || ''}
                      onChange={handleInputChange}
                      placeholder={t('admin.models.placeholders.apiModelId')}
                      className={`${INPUT_CLASS} mt-1 block ${
                        errors.modelId
                          ? 'border-red-500 dark:border-red-400 text-red-900 placeholder-red-300'
                          : ''
                      }`}
                    />
                    {errors.modelId && (
                      <p
                        id={fieldErrorId('modelId')}
                        className="mt-2 text-sm text-red-600 dark:text-red-400"
                      >
                        {errors.modelId}
                      </p>
                    )}
                    <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                      {isEntities
                        ? t(
                            'admin.models.hints.nerServiceModel',
                            'The model the NER service is asked for, as it serves it (for example Davlan/xlm-roberta-base-ner-hrl).'
                          )
                        : t('admin.models.hints.apiModelId')}
                    </p>
                  </div>
                )}

                {/*
                Bedrock builds its endpoint URL from `region` + `modelId` at request time, so
                a URL field would only confuse admins. Hide the field entirely for Bedrock.
              */}
                {data.provider !== 'bedrock' && !runsInIhub && !showsEndpoints && (
                  <div className="col-span-6">
                    <label
                      htmlFor="url"
                      className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      {t('admin.models.fields.url')}
                      <RequiredMark />
                    </label>
                    <input
                      type={isTranscription ? 'text' : 'url'}
                      name="url"
                      id="url"
                      {...fieldErrorAttributes('url', errors.url)}
                      value={data.url || ''}
                      onChange={handleInputChange}
                      placeholder={
                        isTranscription
                          ? data.provider === 'mistral'
                            ? 'wss://api.mistral.ai/v1/audio/transcriptions/realtime'
                            : data.provider === 'openai' || data.provider === 'local'
                              ? 'https://llm-server.llmhub.t-systems.net/v2/audio/transcriptions'
                              : t(
                                  'admin.models.placeholders.realtimeUrl',
                                  'ws://host:8080/v1/realtime'
                                )
                          : isTts
                            ? data.provider === 'google'
                              ? 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:streamGenerateContent'
                              : 'https://api.mistral.ai/v1/audio/speech'
                            : t('admin.models.placeholders.apiUrl')
                      }
                      className={`${INPUT_CLASS} mt-1 block ${
                        errors.url
                          ? 'border-red-500 dark:border-red-400 text-red-900 placeholder-red-300'
                          : ''
                      }`}
                      required
                    />
                    {isTranscription && (
                      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                        {t(
                          'admin.models.hints.realtimeUrl',
                          'Endpoint of the transcription service: a vLLM /v1/realtime WebSocket URL, an OpenAI-compatible /audio/transcriptions URL (Whisper with the OpenAI or Local provider), or the provider’s API. It stays server-side and never reaches the browser.'
                        )}
                      </p>
                    )}
                    {isAnalyzer && (
                      <p className="mt-2 text-sm text-fg-muted">
                        {t(
                          'admin.models.hints.presidioUrl',
                          'Address of the Presidio analyzer you run (its /analyze endpoint; /analyze is added when missing). It is asked in the first three languages listed below, English when none is. Texts go there to be read.'
                        )}
                      </p>
                    )}
                    {isEntities && !isAnalyzer && (
                      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                        {t(
                          'admin.models.hints.nerServiceUrl',
                          'Address of the NER service (the /pooling endpoint of the vLLM NER plugin; /pooling is added when missing). Texts go there to be read.'
                        )}
                      </p>
                    )}
                    {isTts && (
                      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                        {t(
                          'admin.models.hints.ttsUrl',
                          'Speech endpoint of the provider. It stays server-side and never reaches the browser.'
                        )}
                      </p>
                    )}
                    {errors.url && (
                      <p
                        id={fieldErrorId('url')}
                        className="mt-2 text-sm text-red-600 dark:text-red-400"
                      >
                        {errors.url}
                      </p>
                    )}
                  </div>
                )}

                {canHaveEndpoints(data) && (
                  <ModelEndpointsField model={data} errors={errors} onChange={onChange} />
                )}

                {isTts && (
                  <div className="col-span-6 sm:col-span-3">
                    <label
                      htmlFor="ttsVoice"
                      className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      {t('admin.models.fields.ttsVoice', 'Voice')}
                    </label>
                    <input
                      type="text"
                      id="ttsVoice"
                      list="ttsVoiceOptions"
                      value={data.tts?.voice || ''}
                      // Voice ids are slugs or UUIDs: keep only what one can contain.
                      onChange={e =>
                        handleTtsChange('voice', e.target.value.replaceAll(/[^\w-]/g, ''))
                      }
                      placeholder={data.provider === 'google' ? 'Kore' : 'en_paul_neutral'}
                      className={`${INPUT_CLASS} mt-1 block`}
                    />
                    {TTS_PRESET_VOICES[data.provider] && (
                      <datalist id="ttsVoiceOptions">
                        {TTS_PRESET_VOICES[data.provider].map(voice => (
                          <option key={voice} value={voice} />
                        ))}
                      </datalist>
                    )}
                    <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                      {data.provider === 'google'
                        ? t(
                            'admin.models.hints.ttsVoiceGoogle',
                            'One of the prebuilt Gemini voices, such as Kore, Puck or Charon. Each speaks every language, which is detected from the text. Empty uses Kore.'
                          )
                        : t(
                            'admin.models.hints.ttsVoice',
                            'Voice id of the provider: a Mistral preset such as en_paul_neutral, gb_jane_neutral or fr_marie_neutral, or the id of a voice saved in your Mistral account. Empty uses en_paul_neutral.'
                          )}
                    </p>
                  </div>
                )}

                {isTts && (
                  <div className="col-span-6 space-y-2">
                    <span className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                      {t('admin.models.fields.ttsVoices', 'Voices per language')}
                    </span>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      {t(
                        'admin.models.hints.ttsVoices',
                        'A message written in one of these languages is read with that voice; every other language uses the voice above. The language is told from the message itself.'
                      )}
                    </p>
                    {ttsVoiceEntries.map(([code, voice]) => (
                      <div key={code} className="flex items-center gap-2">
                        <select
                          aria-label={t('admin.models.fields.ttsVoiceLanguage', 'Language')}
                          value={code}
                          onChange={e => {
                            const next = e.target.value.replaceAll(/[^a-z]/g, '');
                            setTtsVoices(
                              ttsVoiceEntries.map(([entry, id]) => [
                                entry === code ? next : entry,
                                id
                              ])
                            );
                          }}
                          className="block w-40 py-2 px-3 border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 rounded-md shadow-xs sm:text-sm"
                        >
                          {TTS_LANGUAGES.filter(
                            language =>
                              language === code ||
                              !ttsVoiceEntries.some(([entry]) => entry === language)
                          ).map(language => (
                            <option key={language} value={language}>
                              {languageName(language, i18n.language)}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          list="ttsVoiceOptions"
                          aria-label={t('admin.models.fields.ttsVoice', 'Voice')}
                          value={voice}
                          onChange={e => {
                            const next = e.target.value.replaceAll(/[^\w-]/g, '');
                            setTtsVoices(
                              ttsVoiceEntries.map(([entry, id]) => [
                                entry,
                                entry === code ? next : id
                              ])
                            );
                          }}
                          placeholder={t('admin.models.placeholders.ttsVoiceId', 'Voice id')}
                          className={`${INPUT_CLASS} block flex-1`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setTtsVoices(ttsVoiceEntries.filter(([entry]) => entry !== code))
                          }
                          className="p-2 text-gray-500 hover:text-red-600"
                          title={t('admin.models.ttsVoices.removeLanguage', 'Remove')}
                          aria-label={t('admin.models.ttsVoices.removeLanguage', 'Remove')}
                        >
                          <Icon name="trash" size="sm" />
                        </button>
                      </div>
                    ))}
                    {ttsVoiceEntries.length < TTS_LANGUAGES.length && (
                      <button
                        type="button"
                        onClick={addTtsVoiceLanguage}
                        className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline"
                      >
                        {t('admin.models.ttsVoices.addLanguage', '+ Add a voice for a language')}
                      </button>
                    )}
                    {data.provider === 'mistral' &&
                      (isNewModel ? (
                        <p className="text-sm text-gray-500 dark:text-gray-400">
                          {t(
                            'admin.models.hints.ttsVoicesAfterSave',
                            'Save the model once to browse the provider’s voices and create custom voices here.'
                          )}
                        </p>
                      ) : (
                        <TtsVoicesPanel
                          modelId={data.id}
                          onUseVoice={handleUseVoice}
                          t={t}
                          uiLanguage={i18n.language}
                        />
                      ))}
                  </div>
                )}

                {!runsInIhub && (
                  <div className="col-span-6">
                    <div className="flex items-center gap-2">
                      <label
                        htmlFor="apiKey"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.apiKey', 'API Key')}
                      </label>
                      {apiKeyTooltip && (
                        <Icon
                          name="information-circle"
                          size="sm"
                          className="text-gray-500 dark:text-gray-400 cursor-help"
                          title={apiKeyTooltip}
                        />
                      )}
                    </div>
                    <div className="mt-1 relative rounded-md shadow-xs">
                      <input
                        type="password"
                        name="apiKey"
                        id="apiKey"
                        value={data.apiKey || ''}
                        onChange={handleInputChange}
                        placeholder={
                          data.apiKeySet
                            ? t(
                                'admin.models.placeholders.apiKeySet',
                                'API key is set (leave blank to keep current)'
                              )
                            : t(
                                'admin.models.placeholders.apiKey',
                                'Enter API key (optional - will use environment variable if not set)'
                              )
                        }
                        className={`${INPUT_CLASS} pr-10`}
                      />
                    </div>
                    <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                      {apiKeyLookupHint}
                    </p>
                    {data.apiKeySet && !keyStatus && (
                      <p className="mt-2 text-sm text-blue-600 dark:text-blue-400">
                        {t(
                          'admin.models.hints.apiKeySet',
                          '✓ API key is configured for this model'
                        )}
                      </p>
                    )}
                    {keyStatus && (
                      <div className="mt-3">
                        <ApiKeyStatusBadge status={keyStatus} detailed />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Configuration */}
        <div className="bg-white dark:bg-gray-800 shadow-sm px-4 py-5 sm:rounded-lg sm:p-6">
          <div className="md:grid md:grid-cols-3 md:gap-6">
            <div className="md:col-span-1">
              <h3 className="text-lg font-medium leading-6 text-gray-900 dark:text-gray-100">
                {t('admin.models.edit.configuration')}
              </h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                {t(
                  'admin.models.edit.configurationDesc',
                  'Advanced configuration options for the model'
                )}
              </p>
            </div>
            <div className="mt-5 md:mt-0 md:col-span-2">
              <div className="grid grid-cols-6 gap-6">
                {isEntities && (
                  <div className="col-span-6">
                    <EntityModelSettings model={data} onChange={onChange} isNewModel={isNewModel} />
                  </div>
                )}
                {isChat && (
                  <>
                    <div className="col-span-6 sm:col-span-2">
                      <label
                        htmlFor="contextWindow"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.contextWindow', 'Context Window')}
                        {isFieldRequired('contextWindow', jsonSchema) && (
                          <span className="text-red-500"> *</span>
                        )}
                      </label>
                      <input
                        type="number"
                        name="contextWindow"
                        id="contextWindow"
                        {...fieldErrorAttributes('contextWindow', errors.contextWindow)}
                        value={data.contextWindow || ''}
                        onChange={handleInputChange}
                        min="1"
                        className={`${INPUT_CLASS} mt-1 block ${
                          errors.contextWindow
                            ? 'border-red-500 dark:border-red-400 text-red-900'
                            : ''
                        }`}
                        required={isFieldRequired('contextWindow', jsonSchema)}
                      />
                      {errors.contextWindow && (
                        <p
                          id={fieldErrorId('contextWindow')}
                          className="mt-2 text-sm text-red-600 dark:text-red-400"
                        >
                          {errors.contextWindow}
                        </p>
                      )}
                    </div>
                    <div className="col-span-6 sm:col-span-2">
                      <label
                        htmlFor="maxOutputTokens"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.maxOutputTokens', 'Max Output Tokens')}
                        {isFieldRequired('maxOutputTokens', jsonSchema) && (
                          <span className="text-red-500"> *</span>
                        )}
                      </label>
                      <input
                        type="number"
                        name="maxOutputTokens"
                        id="maxOutputTokens"
                        {...fieldErrorAttributes('maxOutputTokens', errors.maxOutputTokens)}
                        value={data.maxOutputTokens || ''}
                        onChange={handleInputChange}
                        min="1"
                        className={`${INPUT_CLASS} mt-1 block ${
                          errors.maxOutputTokens
                            ? 'border-red-500 dark:border-red-400 text-red-900'
                            : ''
                        }`}
                        placeholder={t('admin.models.placeholders.maxOutputTokens', {
                          defaultValue: 'Default: {{value}}',
                          value: DEFAULT_MAX_OUTPUT_TOKENS
                        })}
                        required={isFieldRequired('maxOutputTokens', jsonSchema)}
                      />
                      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        {t('admin.models.hints.maxOutputTokens', {
                          defaultValue:
                            'Empty means the default ({{value}}), not unlimited. Reasoning models spend their thinking tokens from this limit, so keep it well above the longest answer you expect.',
                          value: DEFAULT_MAX_OUTPUT_TOKENS
                        })}
                      </p>
                      {errors.maxOutputTokens && (
                        <p
                          id={fieldErrorId('maxOutputTokens')}
                          className="mt-2 text-sm text-danger"
                        >
                          {errors.maxOutputTokens}
                        </p>
                      )}
                    </div>
                    <div className="col-span-6 sm:col-span-2">
                      <label
                        htmlFor="maxFileTokens"
                        className="block text-sm font-medium text-admin-fg-body dark:text-admin-fg-body-dark"
                      >
                        {t('admin.models.fields.maxFileTokens', 'Longest file (tokens)')}
                      </label>
                      <input
                        type="number"
                        name="maxFileTokens"
                        id="maxFileTokens"
                        {...fieldErrorAttributes(
                          'maxFileTokens',
                          errors.maxFileTokens,
                          'maxFileTokens-help'
                        )}
                        value={data.maxFileTokens ?? ''}
                        onChange={handleInputChange}
                        min={MAX_FILE_TOKENS_MIN}
                        className={`${INPUT_CLASS} mt-1 block ${
                          errors.maxFileTokens ? 'border-danger' : ''
                        }`}
                        placeholder={t('admin.models.placeholders.maxFileTokens', 'No limit')}
                      />
                      <p
                        id="maxFileTokens-help"
                        className="mt-1 text-xs text-admin-fg-muted dark:text-admin-fg-muted-dark"
                      >
                        {t(
                          'admin.models.hints.maxFileTokens',
                          'A longer file is sent in part: its beginning, its outline and the paragraphs that match the question. The model can read more. Leaves room for more users, but answers about such a file can miss something. One page is about 500 tokens.'
                        )}
                      </p>
                      {errors.maxFileTokens && (
                        <p id={fieldErrorId('maxFileTokens')} className="mt-2 text-sm text-danger">
                          {errors.maxFileTokens}
                        </p>
                      )}
                    </div>
                  </>
                )}

                {!isEntities && (
                  <>
                    <div className="col-span-6 sm:col-span-2">
                      <label
                        htmlFor="concurrency"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.concurrency')}
                      </label>
                      <input
                        type="number"
                        name="concurrency"
                        id="concurrency"
                        {...fieldErrorAttributes('concurrency', errors.concurrency)}
                        value={data.concurrency || ''}
                        onChange={handleInputChange}
                        min="1"
                        className={`${INPUT_CLASS} mt-1 block ${
                          errors.concurrency
                            ? 'border-red-500 dark:border-red-400 text-red-900'
                            : ''
                        }`}
                      />
                      {errors.concurrency && (
                        <p
                          id={fieldErrorId('concurrency')}
                          className="mt-2 text-sm text-red-600 dark:text-red-400"
                        >
                          {errors.concurrency}
                        </p>
                      )}
                    </div>

                    <div className="col-span-6 sm:col-span-2">
                      <label
                        htmlFor="requestDelayMs"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.requestDelay')}
                      </label>
                      <input
                        type="number"
                        name="requestDelayMs"
                        id="requestDelayMs"
                        {...fieldErrorAttributes('requestDelayMs', errors.requestDelayMs)}
                        value={data.requestDelayMs || ''}
                        onChange={handleInputChange}
                        min="0"
                        className={`${INPUT_CLASS} mt-1 block ${
                          errors.requestDelayMs
                            ? 'border-red-500 dark:border-red-400 text-red-900'
                            : ''
                        }`}
                      />
                      {errors.requestDelayMs && (
                        <p
                          id={fieldErrorId('requestDelayMs')}
                          className="mt-2 text-sm text-red-600 dark:text-red-400"
                        >
                          {errors.requestDelayMs}
                        </p>
                      )}
                    </div>

                    <div className="col-span-6 sm:col-span-2">
                      <label
                        htmlFor="connectTimeoutMs"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.connectTimeoutMs', 'Connect Timeout (ms)')}
                      </label>
                      <input
                        type="number"
                        name="connectTimeoutMs"
                        id="connectTimeoutMs"
                        {...fieldErrorAttributes('connectTimeoutMs', errors.connectTimeoutMs)}
                        value={data.connectTimeoutMs ?? ''}
                        onChange={handleInputChange}
                        min="0"
                        max="300000"
                        className={`${INPUT_CLASS} mt-1 block ${
                          errors.connectTimeoutMs
                            ? 'border-red-500 dark:border-red-400 text-red-900'
                            : ''
                        }`}
                      />
                      {errors.connectTimeoutMs && (
                        <p
                          id={fieldErrorId('connectTimeoutMs')}
                          className="mt-2 text-sm text-red-600 dark:text-red-400"
                        >
                          {errors.connectTimeoutMs}
                        </p>
                      )}
                    </div>

                    <div className="col-span-6 sm:col-span-2">
                      <label
                        htmlFor="streamIdleTimeoutMs"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.streamIdleTimeoutMs', 'Stream Idle Timeout (ms)')}
                      </label>
                      <input
                        type="number"
                        name="streamIdleTimeoutMs"
                        id="streamIdleTimeoutMs"
                        {...fieldErrorAttributes('streamIdleTimeoutMs', errors.streamIdleTimeoutMs)}
                        value={data.streamIdleTimeoutMs ?? ''}
                        onChange={handleInputChange}
                        min="0"
                        max="300000"
                        className={`${INPUT_CLASS} mt-1 block ${
                          errors.streamIdleTimeoutMs
                            ? 'border-red-500 dark:border-red-400 text-red-900'
                            : ''
                        }`}
                      />
                      {errors.streamIdleTimeoutMs && (
                        <p
                          id={fieldErrorId('streamIdleTimeoutMs')}
                          className="mt-2 text-sm text-red-600 dark:text-red-400"
                        >
                          {errors.streamIdleTimeoutMs}
                        </p>
                      )}
                    </div>

                    <p className="col-span-6 -mt-3 text-xs text-gray-500 dark:text-gray-400">
                      {t(
                        'admin.models.timeoutsHelp',
                        'Leave empty to use the provider’s value, else the installation’s (Admin → Providers). 0 turns a ceiling off.'
                      )}
                    </p>

                    <div className="col-span-6">
                      <label
                        htmlFor="supportsTools"
                        className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        {t('admin.models.fields.supportsTools', 'Tool Calling')}
                      </label>
                      <select
                        id="supportsTools"
                        name="supportsTools"
                        value={data.supportsTools || 'none'}
                        onChange={handleInputChange}
                        aria-describedby="supportsTools-help"
                        className={`${INPUT_CLASS} mt-1 block`}
                      >
                        {TOOL_SUPPORT_VALUES.map(value => (
                          <option key={value} value={value}>
                            {t(`admin.models.toolSupport.${value}`, TOOL_SUPPORT_LABELS[value])}
                          </option>
                        ))}
                      </select>
                      <p
                        id="supportsTools-help"
                        className="mt-2 text-sm text-gray-500 dark:text-gray-400"
                      >
                        {t(
                          'admin.models.hints.supportsTools',
                          'Whether the model can be given tools, and whether the provider can force it to call one.'
                        )}
                      </p>
                    </div>
                  </>
                )}

                <div className="col-span-6">
                  <fieldset>
                    <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                      {t('admin.models.sections.options', 'Options')}
                    </legend>
                    <div className="mt-4 space-y-4">
                      {!isEntities && (
                        <>
                          <div className="flex items-start">
                            <div className="flex items-center h-5">
                              <input
                                id="supportsVision"
                                name="supportsVision"
                                type="checkbox"
                                checked={data.supportsVision || false}
                                onChange={handleInputChange}
                                className={CHECKBOX_CLASS}
                              />
                            </div>
                            <div className="ml-3 text-sm">
                              <label
                                htmlFor="supportsVision"
                                className="font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t('admin.models.fields.supportsVision', 'Supports Vision')}
                              </label>
                              <p className="text-gray-500 dark:text-gray-400">
                                {t(
                                  'admin.models.hints.supportsVision',
                                  'Enable if this model can process image inputs'
                                )}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-start">
                            <div className="flex items-center h-5">
                              <input
                                id="supportsAudio"
                                name="supportsAudio"
                                type="checkbox"
                                checked={data.supportsAudio || false}
                                onChange={handleInputChange}
                                className={CHECKBOX_CLASS}
                              />
                            </div>
                            <div className="ml-3 text-sm">
                              <label
                                htmlFor="supportsAudio"
                                className="font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t('admin.models.fields.supportsAudio', 'Supports Audio')}
                              </label>
                              <p className="text-gray-500 dark:text-gray-400">
                                {t(
                                  'admin.models.hints.supportsAudio',
                                  'Enable if this model can process audio inputs'
                                )}
                              </p>
                            </div>
                          </div>
                        </>
                      )}
                      {isChat && data.provider === 'local' && (
                        <div className="flex items-start">
                          <div className="flex items-center h-5">
                            <input
                              id="shortPromptsFirst"
                              name="shortPromptsFirst"
                              type="checkbox"
                              checked={data.shortPromptsFirst === true}
                              onChange={handleInputChange}
                              aria-describedby="shortPromptsFirst-help"
                              className={CHECKBOX_CLASS}
                            />
                          </div>
                          <div className="ml-3 text-sm">
                            <label
                              htmlFor="shortPromptsFirst"
                              className="font-medium text-admin-fg-body dark:text-admin-fg-body-dark"
                            >
                              {t('admin.models.fields.shortPromptsFirst', 'Short questions first')}
                            </label>
                            <p
                              id="shortPromptsFirst-help"
                              className="text-admin-fg-muted dark:text-admin-fg-muted-dark"
                            >
                              {t(
                                'admin.models.hints.shortPromptsFirst',
                                'While the server is busy, short questions overtake those with very long files. Only for vLLM started with --scheduling-policy priority; otherwise every request fails.'
                              )}
                            </p>
                          </div>
                        </div>
                      )}
                      {isChat && isVllmProvider && (
                        <div className="flex items-start">
                          <div className="flex items-center h-5">
                            <input
                              id="oneLongPromptAtATime"
                              name="oneLongPromptAtATime"
                              type="checkbox"
                              checked={data.oneLongPromptAtATime === true}
                              onChange={handleInputChange}
                              aria-describedby="oneLongPromptAtATime-help"
                              className={CHECKBOX_CLASS}
                            />
                          </div>
                          <div className="ml-3 text-sm">
                            <label
                              htmlFor="oneLongPromptAtATime"
                              className="font-medium text-admin-fg-body dark:text-admin-fg-body-dark"
                            >
                              {t(
                                'admin.models.fields.oneLongPromptAtATime',
                                'One very long file at a time'
                              )}
                            </label>
                            <p
                              id="oneLongPromptAtATime-help"
                              className="text-admin-fg-muted dark:text-admin-fg-muted-dark"
                            >
                              {t(
                                'admin.models.hints.oneLongPromptAtATime',
                                'Only one file or prompt of about 40,000 tokens or more is answered at a time on each server; the next one waits. Short questions stay fast, but a very long file can wait a minute or more when others are ahead of it.'
                              )}
                            </p>
                          </div>
                        </div>
                      )}
                      {isChat && (
                        <div className="flex items-start">
                          <div className="flex items-center h-5">
                            <input
                              id="parallelToolCalls"
                              name="parallelToolCalls"
                              type="checkbox"
                              checked={data.parallelToolCalls !== false}
                              onChange={handleInputChange}
                              aria-describedby="parallelToolCalls-help"
                              className={CHECKBOX_CLASS}
                            />
                          </div>
                          <div className="ml-3 text-sm">
                            <label
                              htmlFor="parallelToolCalls"
                              className="font-medium text-gray-700 dark:text-gray-300"
                            >
                              {t(
                                'admin.models.fields.parallelToolCalls',
                                'Read-only tool calls side by side'
                              )}
                            </label>
                            <p
                              id="parallelToolCalls-help"
                              className="text-gray-500 dark:text-gray-400"
                            >
                              {t(
                                'admin.models.hints.parallelToolCalls',
                                'Only has an effect while the feature "Read-only tool calls side by side" is on (Admin → Features). Turn it off for a model whose tool calls should run one after the other.'
                              )}
                            </p>
                          </div>
                        </div>
                      )}
                      {isChat && (
                        <div className="flex items-start">
                          <div className="flex items-center h-5">
                            <input
                              id="decideSearchFirst"
                              name="decideSearchFirst"
                              type="checkbox"
                              checked={decidesSearchFirst(data)}
                              onChange={handleInputChange}
                              aria-describedby="decideSearchFirst-help"
                              className={CHECKBOX_CLASS}
                            />
                          </div>
                          <div className="ml-3 text-sm">
                            <label
                              htmlFor="decideSearchFirst"
                              className="font-medium text-fg-secondary"
                            >
                              {t(
                                'admin.models.fields.decideSearchFirst',
                                'Decide first whether to search'
                              )}
                            </label>
                            <p id="decideSearchFirst-help" className="text-fg-muted">
                              {t(
                                'admin.models.hints.decideSearchFirst',
                                'In a chat with web search, iHub asks the model before each answer whether a search is needed. Helps small models, which often answer from memory. Adds about one second to an answer without a search.'
                              )}
                            </p>
                          </div>
                        </div>
                      )}
                      {isChat && (
                        <div className="text-sm" data-testid="model-sub-agents">
                          <label
                            htmlFor="subAgents"
                            className="block font-medium text-fg-secondary"
                          >
                            {t('admin.models.fields.subAgents', 'Sub-agents')}
                          </label>
                          <select
                            id="subAgents"
                            name="subAgents"
                            value={modelSubAgentSettingOf(data)}
                            onChange={event =>
                              handleChange(
                                'subAgents',
                                event.target.value === DEFAULT_MODEL_SUB_AGENT_SETTING
                                  ? undefined
                                  : event.target.value
                              )
                            }
                            aria-describedby="subAgents-help"
                            className={`${INPUT_CLASS} mt-1 max-w-xs`}
                          >
                            <option value="allowed">
                              {t('admin.models.subAgents.allowed', 'Allowed')}
                            </option>
                            <option value="normal">
                              {t('admin.models.subAgents.normal', 'Up to Normal')}
                            </option>
                            <option value="off">
                              {t('admin.models.subAgents.off', 'Not allowed')}
                            </option>
                          </select>
                          <p id="subAgents-help" className="mt-1 text-fg-muted">
                            {t(
                              'admin.models.hints.subAgents',
                              'Only has an effect while the feature "Sub-agents" is on (Admin → Features). An app sets how much it hands to sub-agents; this setting can lower that for every chat on this model, and never raises it. Every sub-agent runs on the model of its chat.'
                            )}
                          </p>
                        </div>
                      )}
                      <div className="flex items-start">
                        <div className="flex items-center h-5">
                          <input
                            id="enabled"
                            name="enabled"
                            type="checkbox"
                            checked={data.enabled !== false}
                            onChange={handleInputChange}
                            className={CHECKBOX_CLASS}
                          />
                        </div>
                        <div className="ml-3 text-sm">
                          <label
                            htmlFor="enabled"
                            className="font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.enabled')}
                          </label>
                        </div>
                      </div>
                      {/* Only a chat model can be the default chat model. */}
                      {isChat && (
                        <div className="flex items-start">
                          <div className="flex items-center h-5">
                            <input
                              id="default"
                              name="default"
                              type="checkbox"
                              checked={data.default || false}
                              onChange={handleInputChange}
                              className={CHECKBOX_CLASS}
                            />
                          </div>
                          <div className="ml-3 text-sm">
                            <label
                              htmlFor="default"
                              className="font-medium text-gray-700 dark:text-gray-300"
                            >
                              {t('admin.models.fields.defaultModel')}
                            </label>
                          </div>
                        </div>
                      )}
                      {!isEntities && (
                        <>
                          <div className="flex items-start">
                            <div className="flex items-center h-5">
                              <input
                                id="supportsImageGeneration"
                                name="supportsImageGeneration"
                                type="checkbox"
                                checked={data.supportsImageGeneration || false}
                                onChange={handleInputChange}
                                className={CHECKBOX_CLASS}
                              />
                            </div>
                            <div className="ml-3 text-sm">
                              <label
                                htmlFor="supportsImageGeneration"
                                className="font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t(
                                  'admin.models.fields.supportsImageGeneration',
                                  'Supports Image Generation'
                                )}
                              </label>
                              <p className="text-gray-500 dark:text-gray-400">
                                {t(
                                  'admin.models.hints.supportsImageGeneration',
                                  'Enable if this model can generate images (e.g., Gemini Image models)'
                                )}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-start">
                            <div className="flex items-center h-5">
                              <input
                                id="autoDiscovery"
                                name="autoDiscovery"
                                type="checkbox"
                                checked={data.autoDiscovery || false}
                                onChange={handleInputChange}
                                disabled={
                                  !(data.provider === 'openai' || data.provider === 'local')
                                }
                                className={CHECKBOX_CLASS}
                              />
                            </div>
                            <div className="ml-3 text-sm">
                              <label
                                htmlFor="autoDiscovery"
                                className={`font-medium ${
                                  data.provider === 'openai' || data.provider === 'local'
                                    ? 'text-gray-700 dark:text-gray-300'
                                    : 'text-gray-500 dark:text-gray-600'
                                }`}
                              >
                                {t('admin.models.fields.autoDiscovery', 'Auto Discovery')}
                              </label>
                              <p className="text-fg-muted">
                                {t(
                                  'admin.models.hints.autoDiscovery',
                                  'Automatically detect the active model from the /v1/models endpoint. Useful for local LLM providers (vLLM, LM Studio, Jan.ai) where the model can change. Only available for OpenAI-compatible providers.'
                                )}
                              </p>
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </fieldset>
                </div>

                {isChat && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.sampling', 'Sampling')}
                      </legend>
                      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                        {t(
                          'admin.models.hints.sampling',
                          "Optional. Leave a field empty to use the model's or provider's own default; nothing is sent for it. A value set here applies to every request to this model."
                        )}
                      </p>
                      <div className="mt-4 grid grid-cols-6 gap-6">
                        {samplingFields.map(({ key, label, ...bounds }) => (
                          <SamplingField
                            key={key}
                            id={`sampling.${key}`}
                            label={label}
                            value={data.sampling?.[key] ?? ''}
                            error={errors[`sampling.${key}`]}
                            placeholder={t(
                              'admin.models.placeholders.samplingDefault',
                              'Provider default'
                            )}
                            onChange={value => handleSamplingChange(key, value)}
                            bounds={bounds}
                          />
                        ))}
                      </div>
                    </fieldset>
                  </div>
                )}

                {isChat && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.marking', 'Output marking')}
                      </legend>
                      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                        {t(
                          'admin.models.hints.marking',
                          'Whether this model marks the text it generates as AI generated. Choose "Provider marks the output" only when the provider confirmed that in writing; $t(product.nameShort) cannot check it. While the EU AI Act features are on, every output still gets a provenance record, whatever you choose here.'
                        )}
                      </p>
                      <EuAiActStateNote
                        hideWhenOn
                        className="mt-3"
                        offText={t(
                          'admin.euAiAct.master.markingOff',
                          'Marking is switched off platform-wide. This setting is saved and applies again when you switch the features on.'
                        )}
                      />
                      <div className="mt-4 grid grid-cols-6 gap-6">
                        <div className="col-span-6 sm:col-span-3">
                          <label
                            htmlFor="contentMarking.text.by"
                            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.markingBy', 'Marking')}
                          </label>
                          <select
                            id="contentMarking.text.by"
                            value={data.contentMarking?.text?.by || 'none'}
                            onChange={e => handleMarkingChange('by', e.target.value)}
                            className={`${INPUT_CLASS} mt-1`}
                          >
                            <option value="none">
                              {t('admin.models.marking.optionNone', 'Not marked')}
                            </option>
                            <option value="provider">
                              {t(
                                'admin.models.marking.optionProvider',
                                'Provider marks the output'
                              )}
                            </option>
                            {(isVllmProvider || data.contentMarking?.text?.by === 'ihub') && (
                              <option value="ihub">
                                {t('admin.models.marking.optionIhub', 'vLLM watermark')}
                              </option>
                            )}
                          </select>
                        </div>
                        {data.contentMarking?.text?.by === 'ihub' && (
                          <>
                            <p className="col-span-6 -mt-2 text-sm text-gray-500 dark:text-gray-400">
                              {t(
                                'admin.models.hints.markingIhub',
                                '$t(product.nameShort) asks vLLM to watermark every answer; the vLLM server holds the key. Greedy sampling (temperature 0) and structured output cannot be watermarked and are recorded as not applied.'
                              )}
                            </p>
                            <div className="col-span-6 sm:col-span-4">
                              <label
                                htmlFor="contentMarking.text.detectorUrl"
                                className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t('admin.models.fields.markingDetectorUrl', 'Detector URL')}
                              </label>
                              <input
                                id="contentMarking.text.detectorUrl"
                                type="url"
                                maxLength={500}
                                value={data.contentMarking?.text?.detectorUrl ?? ''}
                                onChange={e => handleMarkingChange('detectorUrl', e.target.value)}
                                placeholder={derivedDetectorUrl(modelUrl(data))}
                                aria-describedby="contentMarking.text.detectorUrl-help"
                                className={`${INPUT_CLASS} mt-1`}
                              />
                              <p
                                id="contentMarking.text.detectorUrl-help"
                                className="mt-1 text-xs text-gray-500 dark:text-gray-400"
                              >
                                {t(
                                  'admin.models.hints.markingDetectorUrl',
                                  "Optional. Leave empty to use the detection endpoint next to the model URL or, for a model whose chat goes through an iFinder Model Gateway, that gateway. The model's API key goes only to the model URL's own host."
                                )}
                              </p>
                            </div>
                          </>
                        )}
                        {data.contentMarking?.text?.by === 'provider' && (
                          <>
                            <div className="col-span-6 sm:col-span-2">
                              <label
                                htmlFor="contentMarking.text.scheme"
                                className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t('admin.models.fields.markingScheme', 'Scheme')}
                              </label>
                              <input
                                id="contentMarking.text.scheme"
                                type="text"
                                maxLength={64}
                                value={data.contentMarking?.text?.scheme || ''}
                                onChange={e => handleMarkingChange('scheme', e.target.value)}
                                placeholder="synthid"
                                className={`${INPUT_CLASS} mt-1`}
                              />
                            </div>
                            <div className="col-span-6 sm:col-span-2">
                              <label
                                htmlFor="contentMarking.text.statementRef"
                                className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t(
                                  'admin.models.fields.markingStatementRef',
                                  'Statement reference'
                                )}
                              </label>
                              <input
                                id="contentMarking.text.statementRef"
                                type="text"
                                maxLength={500}
                                value={data.contentMarking?.text?.statementRef || ''}
                                onChange={e => handleMarkingChange('statementRef', e.target.value)}
                                className={`${INPUT_CLASS} mt-1`}
                              />
                              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                {t(
                                  'admin.models.hints.markingStatementRef',
                                  "A document name or URL of the provider's written statement. It is only kept as a reference, never opened."
                                )}
                              </p>
                            </div>
                          </>
                        )}
                      </div>
                    </fieldset>
                  </div>
                )}

                {isChat && data.supportsImageGeneration && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.imageMarking', 'Image marking')}
                      </legend>
                      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                        {t(
                          'admin.models.hints.imageMarking',
                          'What the provider embeds in the images this model generates (for example SynthID, an invisible watermark, or a C2PA manifest). $t(product.nameShort) adds no mark of its own and never re-encodes a generated image, so the provider\'s mark stays intact. Choose "Provider marks the output" only when the provider confirmed that in writing; $t(product.nameShort) cannot detect it and records it as declared, never as detected.'
                        )}
                      </p>
                      <div className="mt-4 grid grid-cols-6 gap-6">
                        <div className="col-span-6 sm:col-span-2">
                          <label
                            htmlFor="contentMarking.image.by"
                            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.markingBy', 'Marking')}
                          </label>
                          <select
                            id="contentMarking.image.by"
                            value={data.contentMarking?.image?.by || 'none'}
                            onChange={e => handleImageMarkingChange('by', e.target.value)}
                            className={`${INPUT_CLASS} mt-1`}
                          >
                            <option value="none">
                              {t('admin.models.marking.optionNone', 'Not marked')}
                            </option>
                            <option value="provider">
                              {t(
                                'admin.models.marking.optionProvider',
                                'Provider marks the output'
                              )}
                            </option>
                          </select>
                        </div>
                        {data.contentMarking?.image?.by === 'provider' && (
                          <>
                            <div className="col-span-6 sm:col-span-2">
                              <label
                                htmlFor="contentMarking.image.scheme"
                                className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t('admin.models.fields.markingScheme', 'Scheme')}
                              </label>
                              <input
                                id="contentMarking.image.scheme"
                                type="text"
                                maxLength={100}
                                value={data.contentMarking?.image?.scheme || ''}
                                onChange={e => handleImageMarkingChange('scheme', e.target.value)}
                                placeholder="synthid"
                                className={`${INPUT_CLASS} mt-1`}
                              />
                            </div>
                            <div className="col-span-6 sm:col-span-2">
                              <label
                                htmlFor="contentMarking.image.statementRef"
                                className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t(
                                  'admin.models.fields.markingStatementRef',
                                  'Statement reference'
                                )}
                              </label>
                              <input
                                id="contentMarking.image.statementRef"
                                type="text"
                                maxLength={500}
                                value={data.contentMarking?.image?.statementRef || ''}
                                onChange={e =>
                                  handleImageMarkingChange('statementRef', e.target.value)
                                }
                                className={`${INPUT_CLASS} mt-1`}
                              />
                              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                                {t(
                                  'admin.models.hints.markingStatementRef',
                                  "A document name or URL of the provider's written statement. It is only kept as a reference, never opened."
                                )}
                              </p>
                            </div>
                          </>
                        )}
                      </div>
                    </fieldset>
                  </div>
                )}

                {isChat && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.thinking', 'Reasoning')}
                      </legend>
                      <div className="mt-4 flex items-start">
                        <div className="flex items-center h-5">
                          <input
                            id="thinking.enabled"
                            type="checkbox"
                            checked={data.thinking?.enabled || false}
                            onChange={e => handleThinkingChange('enabled', e.target.checked)}
                            className={CHECKBOX_CLASS}
                          />
                        </div>
                        <div className="ml-3 text-sm">
                          <label
                            htmlFor="thinking.enabled"
                            className="font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.thinkingEnabled', 'Enable reasoning')}
                          </label>
                          <p className="text-gray-500 dark:text-gray-400">
                            {t(
                              'admin.models.hints.thinkingEnabled',
                              'Ask the model to think before answering. The reasoning is returned separately from the answer; leave off and a reasoning model writes its thinking into the answer text instead.'
                            )}
                          </p>
                        </div>
                      </div>
                      {data.thinking?.enabled && (
                        <div className="mt-4 ml-7 space-y-4">
                          <div className="max-w-xs">
                            <label
                              htmlFor="thinking.level"
                              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                            >
                              {t('admin.models.fields.thinkingLevel', 'Reasoning effort')}
                            </label>
                            <select
                              id="thinking.level"
                              value={data.thinking?.level || ''}
                              onChange={e => handleThinkingChange('level', e.target.value)}
                              className={`${INPUT_CLASS} mt-1 block`}
                            >
                              <option value="">
                                {t('admin.models.fields.thinkingLevelDefault', 'Provider default')}
                              </option>
                              <option value="minimal">
                                {t('admin.models.fields.thinkingLevelMinimal', 'Minimal')}
                              </option>
                              <option value="low">
                                {t('admin.models.fields.thinkingLevelLow', 'Low')}
                              </option>
                              <option value="medium">
                                {t('admin.models.fields.thinkingLevelMedium', 'Medium')}
                              </option>
                              <option value="high">
                                {t('admin.models.fields.thinkingLevelHigh', 'High')}
                              </option>
                              <option value="xhigh">
                                {t('admin.models.fields.thinkingLevelXhigh', 'Extra high')}
                              </option>
                            </select>
                            <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                              {t(
                                'admin.models.hints.thinkingLevel',
                                'Sent as reasoning_effort (OpenAI, vLLM) or thinkingLevel (Gemini). Servers that do not support it ignore the value. On vLLM with "Limit reasoning in tokens" it also sets the reasoning budget.'
                              )}
                            </p>
                          </div>
                          {data.provider === 'local' && (
                            <div className="space-y-3">
                              <div className="flex items-start">
                                <div className="flex items-center h-5">
                                  <input
                                    id="thinking.tokenBudget"
                                    type="checkbox"
                                    checked={tokenBudgetOn}
                                    onChange={e => handleTokenBudgetToggle(e.target.checked)}
                                    className={CHECKBOX_CLASS}
                                  />
                                </div>
                                <div className="ml-3 text-sm">
                                  <label
                                    htmlFor="thinking.tokenBudget"
                                    className="font-medium text-gray-700 dark:text-gray-300"
                                  >
                                    {t(
                                      'admin.models.fields.thinkingTokenBudget',
                                      'Limit reasoning in tokens'
                                    )}
                                  </label>
                                  <p className="text-gray-500 dark:text-gray-400">
                                    {t(
                                      'admin.models.hints.thinkingTokenBudget',
                                      'Sends thinking_token_budget, so the model stops thinking and answers once the budget is spent. The vLLM server needs a reasoning parser with start and end markers (for example qwen3) or --reasoning-config; otherwise every request fails.'
                                    )}
                                  </p>
                                </div>
                              </div>
                              <div className="flex items-start">
                                <div className="flex items-center h-5">
                                  <input
                                    id="thinking.preserveThinking"
                                    type="checkbox"
                                    checked={data.thinking?.preserveThinking === true}
                                    onChange={e =>
                                      handleThinkingChange(
                                        'preserveThinking',
                                        e.target.checked || undefined
                                      )
                                    }
                                    className={CHECKBOX_CLASS}
                                  />
                                </div>
                                <div className="ml-3 text-sm">
                                  <label
                                    htmlFor="thinking.preserveThinking"
                                    className="font-medium text-admin-fg-body dark:text-admin-fg-body-dark"
                                  >
                                    {t(
                                      'admin.models.fields.thinkingPreserve',
                                      'Reuse earlier answers from the prompt cache'
                                    )}
                                  </label>
                                  <p className="text-admin-fg-muted dark:text-admin-fg-muted-dark">
                                    {t(
                                      'admin.models.hints.thinkingPreserve',
                                      'For Qwen3.6 on vLLM. When thinking is off, sends preserve_thinking, so the last answer reads in the next turn as it was generated and vLLM does not process it again. Leave it off for models whose chat template does not know this argument.'
                                    )}
                                  </p>
                                </div>
                              </div>
                              {tokenBudgetOn && (
                                <div className="max-w-xs ml-7">
                                  <label
                                    htmlFor="thinking.budgetTokens"
                                    className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                                  >
                                    {t(
                                      'admin.models.fields.thinkingBudgetTokens',
                                      'Reasoning budget'
                                    )}
                                  </label>
                                  <input
                                    id="thinking.budgetTokens"
                                    type="number"
                                    min="1"
                                    step="1"
                                    inputMode="numeric"
                                    value={data.thinking?.budgetTokens ?? ''}
                                    onChange={e => {
                                      if (/^\d*$/.test(e.target.value)) {
                                        handleBudgetTokensChange(e.target.value);
                                      }
                                    }}
                                    placeholder={t(
                                      'admin.models.fields.thinkingBudgetTokensPlaceholder',
                                      'From reasoning effort'
                                    )}
                                    className={`${INPUT_CLASS} mt-1 block`}
                                  />
                                  <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                                    {t(
                                      'admin.models.hints.thinkingBudgetTokens',
                                      'Empty uses the reasoning effort: minimal 512, low 1,024, medium 2,048, high 8,192, extra high 16,384 tokens (none set: medium). Never more than half of the output limit.'
                                    )}
                                  </p>
                                </div>
                              )}
                            </div>
                          )}
                          <div className="flex items-start">
                            <div className="flex items-center h-5">
                              <input
                                id="thinking.thoughts"
                                type="checkbox"
                                checked={data.thinking?.thoughts !== false}
                                onChange={e => handleThinkingChange('thoughts', e.target.checked)}
                                className={CHECKBOX_CLASS}
                              />
                            </div>
                            <div className="ml-3 text-sm">
                              <label
                                htmlFor="thinking.thoughts"
                                className="font-medium text-gray-700 dark:text-gray-300"
                              >
                                {t('admin.models.fields.thinkingThoughts', 'Show reasoning')}
                              </label>
                              <p className="text-gray-500 dark:text-gray-400">
                                {t(
                                  'admin.models.hints.thinkingThoughts',
                                  'Surface the reasoning to users behind the "Show thinking" toggle. Turn off to keep it hidden.'
                                )}
                              </p>
                            </div>
                          </div>
                        </div>
                      )}
                    </fieldset>
                  </div>
                )}

                {supportsPromptCaching(data.provider) && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.promptCaching', 'Prompt Caching')}
                      </legend>
                      <div className="mt-4 flex items-start">
                        <div className="flex items-center h-5">
                          <input
                            id="promptCaching.enabled"
                            type="checkbox"
                            checked={isPromptCachingEnabled(data)}
                            onChange={e =>
                              handleChange('promptCaching', { enabled: e.target.checked })
                            }
                            className={CHECKBOX_CLASS}
                          />
                        </div>
                        <div className="ml-3 text-sm">
                          <label
                            htmlFor="promptCaching.enabled"
                            className="font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.promptCachingEnabled', 'Use prompt caching')}
                          </label>
                          <p className="text-gray-500 dark:text-gray-400">
                            {data.provider === 'openai' || data.provider === 'openai-responses'
                              ? t(
                                  'admin.models.hints.promptCachingOpenAI',
                                  'Sends a cache key so requests that start with the same prompt reuse OpenAI’s cache. On by default for api.openai.com; turn it off for OpenAI-compatible servers that reject unknown parameters.'
                                )
                              : t(
                                  'admin.models.hints.promptCachingExplicit',
                                  'Marks the tools, system prompt and conversation for caching. Cached input costs about a tenth of normal input, but writing it costs a quarter more, so this pays off when the same app is used again within five minutes. Only for models that support prompt caching.'
                                )}
                          </p>
                        </div>
                      </div>
                    </fieldset>
                  </div>
                )}

                {/* Image Generation Configuration */}
                {['anthropic', 'google', 'openai-responses'].includes(data.provider) && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.nativeWebSearch', 'Native Web Search')}
                      </legend>
                      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                        {t(
                          'admin.models.hints.nativeWebSearch',
                          "Apps with web search use the provider's built-in search on this model. Turn it off for models or gateways that do not support it; they fall back to Brave Search."
                        )}
                      </p>
                      <div className="mt-4 space-y-4">
                        <div className="flex items-start">
                          <div className="flex items-center h-5">
                            <input
                              id="nativeWebSearch.enabled"
                              type="checkbox"
                              checked={data.nativeWebSearch?.enabled !== false}
                              onChange={e =>
                                handleChange('nativeWebSearch', {
                                  ...data.nativeWebSearch,
                                  enabled: e.target.checked
                                })
                              }
                              className={CHECKBOX_CLASS}
                            />
                          </div>
                          <div className="ml-3 text-sm">
                            <label
                              htmlFor="nativeWebSearch.enabled"
                              className="font-medium text-gray-700 dark:text-gray-300"
                            >
                              {t(
                                'admin.models.fields.nativeWebSearchEnabled',
                                'Use native web search'
                              )}
                            </label>
                          </div>
                        </div>

                        {data.provider === 'anthropic' &&
                          data.nativeWebSearch?.enabled !== false && (
                            <>
                              <div>
                                <label
                                  htmlFor="nativeWebSearch.toolVersion"
                                  className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                                >
                                  {t(
                                    'admin.models.fields.nativeWebSearchToolVersion',
                                    'Web search tool version'
                                  )}
                                </label>
                                <select
                                  id="nativeWebSearch.toolVersion"
                                  value={data.nativeWebSearch?.toolVersion || 'web_search_20250305'}
                                  onChange={e =>
                                    handleChange('nativeWebSearch', {
                                      ...data.nativeWebSearch,
                                      toolVersion: e.target.value
                                    })
                                  }
                                  className="mt-1 block w-full py-2 px-3 border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 rounded-md shadow-xs focus:outline-hidden focus:ring-admin-accent focus:border-admin-accent sm:text-sm"
                                >
                                  <option value="web_search_20250305">
                                    web_search_20250305 —{' '}
                                    {t(
                                      'admin.models.fields.nativeWebSearchVersionBasic',
                                      'basic (all Claude models, Vertex AI, Foundry)'
                                    )}
                                  </option>
                                  <option value="web_search_20260209">
                                    web_search_20260209 —{' '}
                                    {t(
                                      'admin.models.fields.nativeWebSearchVersionFiltering',
                                      'dynamic filtering (Claude 4.6 and later)'
                                    )}
                                  </option>
                                  <option value="web_search_20260318">
                                    web_search_20260318 —{' '}
                                    {t(
                                      'admin.models.fields.nativeWebSearchVersionInclusion',
                                      'dynamic filtering + response inclusion (Claude 4.6 and later)'
                                    )}
                                  </option>
                                </select>
                                <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                                  {t(
                                    'admin.models.hints.nativeWebSearchToolVersion',
                                    'Newer versions let Claude filter search results in code before they reach the context window, which saves tokens on search-heavy prompts. Google Cloud and Azure-hosted Foundry only offer the basic version.'
                                  )}
                                </p>
                              </div>
                              <div className="flex items-start">
                                <div className="flex items-center h-5">
                                  <input
                                    id="nativeWebSearch.dynamicFiltering"
                                    type="checkbox"
                                    disabled={
                                      (data.nativeWebSearch?.toolVersion ||
                                        'web_search_20250305') === 'web_search_20250305'
                                    }
                                    checked={data.nativeWebSearch?.dynamicFiltering === true}
                                    onChange={e =>
                                      handleChange('nativeWebSearch', {
                                        ...data.nativeWebSearch,
                                        dynamicFiltering: e.target.checked
                                      })
                                    }
                                    className={CHECKBOX_CLASS}
                                  />
                                </div>
                                <div className="ml-3 text-sm">
                                  <label
                                    htmlFor="nativeWebSearch.dynamicFiltering"
                                    className="font-medium text-gray-700 dark:text-gray-300"
                                  >
                                    {t(
                                      'admin.models.fields.nativeWebSearchDynamicFiltering',
                                      'Enable dynamic filtering'
                                    )}
                                  </label>
                                  <p className="text-gray-500 dark:text-gray-400">
                                    {t(
                                      'admin.models.hints.nativeWebSearchDynamicFiltering',
                                      'Runs web search from code execution (Claude 4.6 or later on the Claude API). When off, the newer tool version is called directly.'
                                    )}
                                  </p>
                                </div>
                              </div>
                            </>
                          )}
                      </div>
                    </fieldset>
                  </div>
                )}

                {data.supportsImageGeneration && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.imageGeneration', 'Image Generation Settings')}
                      </legend>
                      <div className="mt-4 grid grid-cols-6 gap-6">
                        <div className="col-span-6 sm:col-span-3">
                          <label
                            htmlFor="imageGeneration.aspectRatio"
                            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.aspectRatio', 'Aspect Ratio')}
                          </label>
                          <select
                            id="imageGeneration.aspectRatio"
                            value={data.imageGeneration?.aspectRatio || '1:1'}
                            onChange={e =>
                              handleChange('imageGeneration', {
                                ...data.imageGeneration,
                                aspectRatio: e.target.value
                              })
                            }
                            className="mt-1 block w-full py-2 px-3 border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 rounded-md shadow-xs focus:outline-hidden focus:ring-admin-accent focus:border-admin-accent sm:text-sm"
                          >
                            <option value="1:1">
                              {t('admin.models.aspectRatio.r1x1', '1:1 (Square)')}
                            </option>
                            <option value="16:9">
                              {t('admin.models.aspectRatio.r16x9', '16:9 (Landscape)')}
                            </option>
                            <option value="9:16">
                              {t('admin.models.aspectRatio.r9x16', '9:16 (Portrait)')}
                            </option>
                            <option value="5:4">5:4</option>
                            <option value="4:5">4:5</option>
                            <option value="3:2">3:2</option>
                            <option value="2:3">2:3</option>
                            <option value="3:4">3:4</option>
                            <option value="4:3">4:3</option>
                            <option value="21:9">
                              {t('admin.models.aspectRatio.r21x9', '21:9 (Ultrawide)')}
                            </option>
                          </select>
                        </div>

                        <div className="col-span-6 sm:col-span-3">
                          <label
                            htmlFor="imageGeneration.quality"
                            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.imageQuality', 'Image Quality')}
                          </label>
                          <select
                            id="imageGeneration.quality"
                            value={data.imageGeneration?.quality || 'Medium'}
                            onChange={e =>
                              handleChange('imageGeneration', {
                                ...data.imageGeneration,
                                quality: e.target.value
                              })
                            }
                            className="mt-1 block w-full py-2 px-3 border border-admin-control-border dark:border-admin-control-border-dark bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 rounded-md shadow-xs focus:outline-hidden focus:ring-admin-accent focus:border-admin-accent sm:text-sm"
                          >
                            <option value="Low">
                              {t('admin.models.imageQuality.low', 'Low (1K)')}
                            </option>
                            <option value="Medium">
                              {t('admin.models.imageQuality.medium', 'Medium (2K)')}
                            </option>
                            <option value="High">
                              {t('admin.models.imageQuality.high', 'High (4K)')}
                            </option>
                          </select>
                        </div>

                        <div className="col-span-6 sm:col-span-3">
                          <label
                            htmlFor="imageGeneration.maxReferenceImages"
                            className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                          >
                            {t('admin.models.fields.maxReferenceImages', 'Max Reference Images')}
                          </label>
                          <input
                            type="number"
                            id="imageGeneration.maxReferenceImages"
                            value={data.imageGeneration?.maxReferenceImages || 14}
                            onChange={e =>
                              handleChange('imageGeneration', {
                                ...data.imageGeneration,
                                maxReferenceImages: Number.parseInt(e.target.value, 10)
                              })
                            }
                            min="1"
                            max="14"
                            className={`${INPUT_CLASS} mt-1 block`}
                          />
                          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                            {t(
                              'admin.models.hints.maxReferenceImages',
                              'Maximum number of reference images (1-14)'
                            )}
                          </p>
                        </div>
                      </div>
                    </fieldset>
                  </div>
                )}

                {/* Provider-specific configuration (adapter-declared schema). */}
                {providerSchema?.fields?.length > 0 && (
                  <div className="col-span-6">
                    <fieldset>
                      <legend className="text-base font-medium text-gray-900 dark:text-gray-100">
                        {t('admin.models.sections.providerConfig')}
                      </legend>
                      <div className="mt-4 grid grid-cols-6 gap-6">
                        {providerSchema.fields.map(field => {
                          const value =
                            data.config?.[field.key] ??
                            (field.default !== undefined ? field.default : '');
                          const label =
                            (field.label && (field.label[DEFAULT_LANGUAGE] || field.label.en)) ||
                            field.key;
                          const description =
                            field.description &&
                            (field.description[DEFAULT_LANGUAGE] || field.description.en);
                          const inputId = `config.${field.key}`;
                          return (
                            <div key={field.key} className="col-span-6 sm:col-span-3">
                              <label
                                htmlFor={inputId}
                                className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                              >
                                {label}
                                {field.required && <span className="text-red-500"> *</span>}
                              </label>
                              {field.type === 'json' ? (
                                <JsonConfigField
                                  id={inputId}
                                  value={data.config?.[field.key]}
                                  onChange={parsed => handleConfigChange(field.key, parsed)}
                                  className={`${MONO_INPUT_CLASS} mt-1`}
                                />
                              ) : Array.isArray(field.enumHint) && field.enumHint.length > 0 ? (
                                <input
                                  id={inputId}
                                  list={`${inputId}-options`}
                                  type="text"
                                  value={value}
                                  onChange={e => handleConfigChange(field.key, e.target.value)}
                                  className={`${INPUT_CLASS} mt-1 block`}
                                />
                              ) : (
                                <input
                                  id={inputId}
                                  type={field.type === 'number' ? 'number' : 'text'}
                                  value={value}
                                  onChange={e =>
                                    handleConfigChange(
                                      field.key,
                                      field.type === 'number'
                                        ? Number(e.target.value)
                                        : e.target.value
                                    )
                                  }
                                  className={`${INPUT_CLASS} mt-1 block`}
                                />
                              )}
                              {Array.isArray(field.enumHint) && field.enumHint.length > 0 && (
                                <datalist id={`${inputId}-options`}>
                                  {field.enumHint.map(opt => (
                                    <option key={opt} value={opt} />
                                  ))}
                                </datalist>
                              )}
                              {description && (
                                <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                                  {description}
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </fieldset>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* User hint shown in the chat when the model is selected */}
        {!isEntities && (
          <ModelHintSection
            hint={data.hint}
            onChange={hint => {
              if (hint) {
                handleChange('hint', hint);
              } else {
                const rest = { ...data };
                delete rest.hint;
                onChange(rest);
              }
            }}
            currentLanguage={i18n.language}
          />
        )}
      </AdminFormErrorFrame>
      {syncVisible && (
        <GatewaySyncDialog
          providerId={syncProvider.id}
          modelId={data.id}
          onClose={() => {
            setSyncOpen(false);
            setSyncDismissed(true);
          }}
          onSynced={onSynced}
        />
      )}
    </>
  );
}

export default ModelFormEditor;
