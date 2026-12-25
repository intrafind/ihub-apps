// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The entity models an admin can add on Admin → Models (#4434 slices 4 and
 * 5): a new model of type "Entity model" can start from an entry, and its
 * files are then installed from it.
 *
 * The Docker image holds no model. An entry names a model at a fixed
 * revision, with the size and SHA-256 of every file: the install job checks
 * each file before the model is used, so a changed file on the model's page
 * is refused instead of run. `settings` become the new model's `entities`
 * settings (`validators/entityModelSettingsSchema.js`).
 *
 * Only models whose licence and training data allow commercial use are
 * listed (decided on #4433). Measured numbers: `docs/guardrails-evaluation.md`.
 *
 * @module services/guardrails/detectors/entities/catalogue
 */

const PRIVAITE_REVISION = 'e5f6a01d465c9a2489a74a95ff1151359b759213';
const PRIVAITE_BASE = `https://huggingface.co/crp4222/privaite-pii-minilm/resolve/${PRIVAITE_REVISION}`;

const NEWMEAN_REVISION = '8bc82e6df72c0066f959ebac8e61512500cb69cb';
const NEWMEAN_BASE = `https://huggingface.co/newmean-ai/pii-small/resolve/${NEWMEAN_REVISION}`;

/**
 * @typedef {Object} CatalogueFile
 * @property {string} url - Pinned to a revision
 * @property {string} as - The file name in the model folder
 * @property {number} size - Bytes
 * @property {string} sha256 - Hex
 */

/**
 * @typedef {Object} CatalogueEntry
 * @property {string} id - The catalogue entry's id, and the model id it suggests
 * @property {string} name
 * @property {Object<string, string>} description - Per language
 * @property {string} source - The model's page
 * @property {string} revision
 * @property {CatalogueFile[]} files
 * @property {Object} settings - The new model's `entities` settings
 */

/** @type {ReadonlyArray<CatalogueEntry>} */
export const ENTITY_MODEL_CATALOGUE = Object.freeze([
  Object.freeze({
    id: 'privaite-pii-minilm',
    name: 'PrivAiTe PII MiniLM (int8)',
    description: Object.freeze({
      en: 'Finds names, addresses, organisations and dates of birth in German and English text. Runs in iHub.',
      de: 'Findet Namen, Adressen, Organisationen und Geburtsdaten in deutschem und englischem Text. Läuft in iHub.'
    }),
    source: 'https://huggingface.co/crp4222/privaite-pii-minilm',
    revision: PRIVAITE_REVISION,
    files: Object.freeze([
      {
        url: `${PRIVAITE_BASE}/onnx/model_int8.onnx`,
        as: 'model.onnx',
        size: 118087010,
        sha256: '35cb6a950f5b278e7e1b351a7a8b2c5abd568748b85cfdf86765bff4b5a81fe8'
      },
      {
        url: `${PRIVAITE_BASE}/tokenizer.json`,
        as: 'tokenizer.json',
        size: 17098185,
        sha256: '6a6f2c02b4616015a30796de35f617d6a0edfb7d7ab666732f31492c2ebcaebd'
      },
      {
        url: `${PRIVAITE_BASE}/config.json`,
        as: 'config.json',
        size: 2144,
        sha256: '21cd11839c2ce490d941cb954c797ea757fafd98fa053bdf04d38f57ec33fc3d'
      },
      {
        url: `${PRIVAITE_BASE}/tokenizer_config.json`,
        as: 'tokenizer_config.json',
        size: 362,
        sha256: '24e680fed330a04c25f7c4573ca12cb1cf8cafc1e60c56db4fec6c731f191b0a'
      },
      {
        // The attribution the training data's licences ask for.
        url: `${PRIVAITE_BASE}/NOTICE`,
        as: 'NOTICE',
        size: 4192,
        sha256: '94f6170f733153a39e2838408db106ac97f9f4d19fee226894b8d9dd475d4893'
      }
    ]),
    settings: Object.freeze({
      source: 'https://huggingface.co/crp4222/privaite-pii-minilm',
      // Measured on German and English (docs/guardrails-evaluation.md).
      languages: ['de', 'en'],
      kinds: {
        PERSON: 'name',
        ADDRESS: 'address',
        // Streets and towns written without a house number.
        LOCATION: 'address',
        ORGANIZATION: 'organisation',
        DATE_OF_BIRTH: 'dateOfBirth'
      },
      minScore: 0.5,
      maxTokens: 256,
      runtime: { engine: 'auto', device: 'cpu', threads: 2 },
      licence: {
        model: 'BSD-3-Clause',
        trainingData: [
          'nvidia/Nemotron-PII (CC-BY-4.0)',
          'ai4privacy/pii-masking-openpii-1m (CC-BY-4.0)',
          'gretelai/gretel-pii-masking-en-v1 (Apache-2.0)',
          'gretelai/synthetic_pii_finance_multilingual (Apache-2.0)',
          'joelniklaus/mapa (CC-BY-4.0)',
          'MultiCoNER v2 (CC-BY-4.0)',
          'NewsEye subset of HIPE-2022 (CC-BY-4.0)',
          'Europeana Newspapers NER (CC0)',
          'LeNER-Br (MIT)',
          'SmartData (CC-BY-4.0)',
          'MEDDOCAN (CC-BY-4.0)',
          'NERDE (CC-BY-4.0)',
          'SEI (CC-BY-4.0)',
          'InLegalNER (MIT)',
          'Broad Twitter Corpus (CC-BY-4.0)',
          'WNUT-17 Emerging Entities (CC-BY-4.0)'
        ],
        note: 'Base model: Microsoft Multilingual-MiniLM (MIT). The CC-BY-4.0 data sets ask for attribution: the NOTICE file in the model folder gives it.'
      }
    })
  }),
  // Small enough for the browser (#4437); also runs on the server.
  Object.freeze({
    id: 'newmean-pii-small',
    name: 'newmean PII small (4-bit)',
    description: Object.freeze({
      en: 'Finds names, addresses and dates of birth in 54 languages. Small enough to run in the browser too.',
      de: 'Findet Namen, Adressen und Geburtsdaten in 54 Sprachen. Klein genug, um auch im Browser zu laufen.'
    }),
    source: 'https://huggingface.co/newmean-ai/pii-small',
    revision: NEWMEAN_REVISION,
    files: Object.freeze([
      {
        url: `${NEWMEAN_BASE}/onnx/model_q4.onnx`,
        as: 'model.onnx',
        size: 7112241,
        sha256: '1cbd7e8e4d840db3d919838fc9dc4496a324af40016508faf71ba2d001ad9e4d'
      },
      {
        url: `${NEWMEAN_BASE}/tokenizer.json`,
        as: 'tokenizer.json',
        size: 2554906,
        sha256: '547c77a3f8f9ef1373006affb044bc8d487868a11e3cd199e72e6ba2266969fa'
      },
      {
        url: `${NEWMEAN_BASE}/config.json`,
        as: 'config.json',
        size: 1345,
        sha256: '2edd6c489a50d444a7362f17252e0ade2a71786279fa267dec85b58aa2e2b391'
      },
      {
        url: `${NEWMEAN_BASE}/tokenizer_config.json`,
        as: 'tokenizer_config.json',
        size: 340,
        sha256: 'e7d65c11cae92e4995e5a41f7c78593ab90096cbc35f3e0e7f96120bb1080d76'
      },
      {
        url: `${NEWMEAN_BASE}/NOTICE`,
        as: 'NOTICE',
        size: 4013,
        sha256: '53b56986ca2a82e84b5a389df228e942d5c0dee1c6b30dee82c51988a9b99e19'
      }
    ]),
    settings: Object.freeze({
      source: 'https://huggingface.co/newmean-ai/pii-small',
      // Measured on German and English (docs/guardrails-evaluation.md).
      languages: ['de', 'en'],
      kinds: {
        PERSON: 'name',
        // A person named indirectly, such as by first name only.
        PERSON_L2: 'name',
        ADDRESS: 'address',
        DATE_OF_BIRTH: 'dateOfBirth'
      },
      minScore: 0.5,
      maxTokens: 256,
      browser: true,
      runtime: { engine: 'auto', device: 'cpu', threads: 2 },
      licence: {
        model: 'Apache-2.0',
        trainingData: [
          'Synthetic texts the publisher generated with Claude models; no third-party data set'
        ],
        note: 'Base model: Microsoft mMiniLMv2 (MIT), with the XLM-R tokenizer (MIT). The NOTICE file in the model folder has the attributions.'
      }
    })
  })
]);

/**
 * A new model's config from a catalogue entry, as Admin → Models offers it.
 *
 * @param {CatalogueEntry} entry
 * @returns {Object}
 */
export function catalogueModel(entry) {
  return {
    id: entry.id,
    modelId: entry.id,
    modelType: 'entities',
    provider: 'onnx',
    name: { en: entry.name, de: entry.name },
    description: { ...entry.description },
    enabled: true,
    entities: { ...structuredClone(entry.settings), catalogueId: entry.id }
  };
}

/**
 * The catalogue entry of an id.
 *
 * @param {string} id
 * @returns {CatalogueEntry|null}
 */
export function catalogueEntry(id) {
  return ENTITY_MODEL_CATALOGUE.find(entry => entry.id === id) || null;
}
