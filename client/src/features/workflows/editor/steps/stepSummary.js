// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { outputName, referenceLabel, stepTitle } from '../../steps/stepLabels';
import { READ_NOTES_ACTION, integrationsOfCatalog, normalizeActionId } from './stepCatalog';
import { localText } from './stepText';
import { knownValuesOf, schemaOfReference } from './stepValues';

/**
 * What a step does, in one line of the step list: the start of its text, what
 * it reads, the question it asks. The values in a text are parts of their own,
 * so the list shows their names and no template code.
 *
 * @module features/workflows/editor/steps/stepSummary
 */

/** `{{#each list}} … {{/each}}`: one block per entry of a list. */
const EACH_BLOCK =
  /\{\{\s*#each\s+([A-Za-z_][A-Za-z0-9_-]*)([^{}]*)\}\}[\s\S]*?\{\{\s*\/each\s*\}\}/g;
/** `{{name}}`, `{{name.field}}`, or a word of the template language. */
const TOKEN = /\{\{\s*([^{}]*?)\s*\}\}/g;
/** Words of the template language, which say nothing to a reader. */
const TEMPLATE_CODE = /^[#/]|^else\b/;

/** A mark for the place of a value in a translated sentence. */
const mark = index => String.fromCharCode(0xe000 + index);
const MARKS = /([\ue000-\ue0ff])/;

/** A translated sentence with values in it, as parts; `write` gets the marks to put in. */
function sentence(values, write) {
  return write(...values.map((_, index) => mark(index)))
    .split(MARKS)
    .filter(Boolean)
    .map(piece => (MARKS.test(piece) ? values[piece.charCodeAt(0) - 0xe000] : piece));
}

/** Whether a step gives something else beside this output, so that its title alone is not enough. */
function needsName(step, output, fields) {
  if (step.kind === 'check') return output === 'value';
  if (step.kind === 'ask-person') return output === 'text';
  return step.kind === 'agent-step' && output === 'data' && !fields.length;
}

/**
 * The name of what a reference reads, as short as a list needs it: an input by
 * its label, a result by the title of its step.
 *
 * @param {Function} t
 * @param {string} reference
 * @param {Map<string, Object>} stepsById
 * @param {string} language
 * @returns {string}
 */
export function valueName(t, reference, stepsById, language) {
  const [root, name, ...rest] = String(reference || '').split('.');
  if (root === 'input') {
    const start = [...stepsById.values()].find(step => step.kind === 'start');
    const label = localText(start?.inputs?.[name]?.label, language) || name;
    return [label, ...rest].join(' → ');
  }
  if (root === 'steps' && stepsById.has(name)) {
    // `output` and the result itself say nothing that the title does not say.
    const step = stepsById.get(name);
    const [, output, ...fields] = rest;
    const named = needsName(step, output, fields) ? [outputName(t, step, output)] : [];
    return [stepTitle(t, step, language), ...named, ...fields].join(' → ');
  }
  return referenceLabel(t, reference, stepsById, language);
}

/**
 * A text with its values as parts: strings, and `{ value }` for the name of
 * what stands there.
 *
 * @param {Function} t
 * @param {string} text - Such as the instructions of an Agent step.
 * @param {Object} [variables] - The named values of the step.
 * @param {Map<string, Object>} stepsById
 * @param {string} language
 * @returns {Array<string|{value: string}>}
 */
export function textParts(t, text, variables, stepsById, language) {
  const values = [];
  const put = value => {
    values.push({ value });
    return mark(values.length - 1);
  };
  const nameOf = path => {
    const [name, ...fields] = path.split('.');
    const stored = Object.hasOwn(variables || {}, name) ? variables[name] : undefined;
    const reference = typeof stored === 'string' ? stored : stored?.ref;
    // A name without a value stays as it is written: the form points it out.
    if (stored === undefined) return `{{${path}}}`;
    if (!reference) return typeof stored === 'object' ? name : String(stored);
    return [valueName(t, reference, stepsById, language), ...fields].join(' → ');
  };
  const marked = String(text || '')
    .replace(/[\ue000-\ue0ff]/g, '')
    .replace(EACH_BLOCK, (_, name, path) =>
      // The places of a sentence are limited to one block of characters.
      values.length > 200
        ? ''
        : put(
            t('workflows.stepEditor.summary.eachOf', 'Each entry of {{list}}', {
              list: nameOf(`${name}${path.trim()}`)
            })
          )
    )
    .replace(TOKEN, (_, path) =>
      TEMPLATE_CODE.test(path) || values.length > 200 ? '' : put(nameOf(path))
    )
    .replace(/\s+/g, ' ')
    .trim();
  return sentence(values, () => marked);
}

/** One comparison of a condition in words, or null when it is no simple one. */
function comparisonParts(t, condition, context) {
  const [operator] = Object.keys(condition || {});
  const operands = operator === 'exists' ? [condition.exists] : condition?.[operator];
  const reference = Array.isArray(operands) ? operands[0]?.ref : null;
  if (!reference) return null;
  const { stepsById, language, workflow, step } = context;
  const compared = operands[1];
  if (compared && typeof compared === 'object') return null;
  const schema = schemaOfReference(workflow, reference, step);
  const known = (knownValuesOf(schema) || []).find(entry => entry.value === compared);
  let word = String(compared ?? '');
  if (compared === true) word = t('workflows.stepEditor.comparedTypes.yes', 'Yes');
  else if (compared === false) word = t('workflows.stepEditor.comparedTypes.no', 'No');
  else if (known && schema.check) word = t(`workflows.stepEditor.verdicts.${compared}`, word);
  else if (known) word = localText(known.label, language) || word;
  if (operator !== 'exists' && !word) return null;
  const write = {
    exists: value => t('workflows.stepEditor.summary.exists', '{{value}} is there', { value }),
    equals: value =>
      t('workflows.stepEditor.summary.equals', '{{value}} is “{{compared}}”', {
        value,
        compared: word
      }),
    notEquals: value =>
      t('workflows.stepEditor.summary.notEquals', '{{value}} is not “{{compared}}”', {
        value,
        compared: word
      }),
    contains: value =>
      t('workflows.stepEditor.summary.contains', '{{value}} contains “{{compared}}”', {
        value,
        compared: word
      }),
    greater: value =>
      t('workflows.stepEditor.summary.greater', '{{value}} is greater than {{compared}}', {
        value,
        compared: word
      }),
    less: value =>
      t('workflows.stepEditor.summary.less', '{{value}} is less than {{compared}}', {
        value,
        compared: word
      })
  }[operator];
  if (!write) return null;
  return sentence([{ value: valueName(t, reference, stepsById, language) }], write);
}

/** The condition of a Branch in words; several comparisons are joined by "and" or "or". */
function conditionParts(t, condition, context) {
  const mode = ['and', 'or'].find(name => Array.isArray(condition?.[name]));
  const terms = mode ? condition[mode] : [condition];
  const words = terms.map(term => comparisonParts(t, term, context));
  if (words.includes(null)) {
    return mode ? [t('workflows.stepEditor.summary.conditions', 'Several conditions')] : [];
  }
  const joint =
    mode === 'or'
      ? t('workflows.stepEditor.summary.or', 'or')
      : t('workflows.stepEditor.summary.and', 'and');
  return words.flatMap((parts, index) => (index ? [` ${joint} `, ...parts] : parts));
}

/** The names of some tools: web search, an integration, an action of one. */
function toolNames(t, tools, catalog, language) {
  const names = new Map([['web-search', t('workflows.stepEditor.tools.webSearch', 'Web search')]]);
  for (const engine of catalog?.webSearchEngines || []) {
    names.set(engine.id, t('workflows.stepEditor.tools.webSearch', 'Web search'));
  }
  for (const integration of integrationsOfCatalog(catalog?.tools, language)) {
    names.set(integration.id, integration.name);
    for (const action of integration.actions) {
      names.set(action.value, `${integration.name}: ${action.name}`);
    }
  }
  return (tools || []).map(tool => names.get(tool) || tool);
}

/** A short list: the first names, and how many more there are. */
function shortList(t, names, most = 3) {
  if (names.length <= most) return names.join(', ');
  return t('workflows.stepEditor.summary.more', '{{list}} and {{number}} more', {
    list: names.slice(0, most).join(', '),
    number: names.length - most
  });
}

/** Where a Find documents step searches. */
function placeParts(t, step, { stepsById, language, catalog }) {
  if (step.source !== 'project') return [step.source === 'ifinder' ? 'iFinder' : step.source];
  const reference = step.project?.ref;
  if (reference) return [{ value: valueName(t, reference, stepsById, language) }];
  const project = (catalog?.projects || []).find(entry => entry.id === step.project);
  const named = localText(project?.name, language);
  return [named || t('workflows.stepEditor.sources.project', 'A project')];
}

/** The groups of parts of a summary, by kind; an empty group is left out. */
function groupsOf(t, step, context) {
  const { stepsById, language, catalog } = context;
  const chip = reference =>
    reference ? [{ value: valueName(t, reference, stepsById, language) }] : [];
  const text = value => textParts(t, value, step.variables, stepsById, language);
  switch (step.kind) {
    case 'start': {
      const inputs = Object.entries(step.inputs || {}).map(
        ([name, input]) => localText(input?.label, language) || name
      );
      return [
        [
          inputs.length
            ? t('workflows.stepEditor.summary.asksFor', 'Asks for: {{list}}', {
                list: shortList(t, inputs, 5)
              })
            : t('workflows.stepEditor.summary.asksNothing', 'Asks for nothing')
        ]
      ];
    }
    case 'agent-step': {
      const skills = step.skills || [];
      return [
        text(step.instructions),
        [shortList(t, toolNames(t, step.tools, catalog, language))],
        skills.length
          ? [
              t('workflows.stepEditor.summary.skills', 'Skills: {{list}}', {
                list: shortList(t, skills)
              })
            ]
          : []
      ];
    }
    case 'find-documents': {
      const queries = [step.search, ...(step.queries || [])].filter(query =>
        typeof query === 'string' ? query.trim() : query?.ref
      );
      const words = queries.flatMap((query, index) => [
        ...(index ? [', '] : []),
        ...(typeof query === 'string' ? [query] : chip(query.ref))
      ]);
      return [words, step.source ? placeParts(t, step, context) : []];
    }
    case 'extract': {
      const fields = Object.entries(step.schema?.properties || {}).map(
        ([name, field]) => field?.title || name
      );
      return [chip(step.documents), fields.length ? [shortList(t, fields, 5)] : []];
    }
    case 'for-each':
      return [
        step.items
          ? sentence(chip(step.items), list =>
              t('workflows.stepEditor.summary.goesThrough', 'Goes through {{list}}', { list })
            )
          : []
      ];
    case 'check':
      return [
        chip(step.target),
        (step.criteria || [])
          .map(entry => (typeof entry === 'string' ? entry : entry?.text))
          .filter(Boolean)
          .slice(0, 3)
          .map((entry, index) => (index ? `, ${entry}` : entry))
      ];
    case 'ask-person': {
      const choices = (step.options || []).map(
        option => localText(option.label, language) || option.value
      );
      return [
        text(step.question),
        step.answer === 'choice' && choices.length ? [shortList(t, choices, 4)] : []
      ];
    }
    case 'branch':
      return [conditionParts(t, step.when, { ...context, step })];
    case 'action': {
      const id = normalizeActionId(step.action);
      if (id === READ_NOTES_ACTION) {
        return [[t('workflows.stepEditor.readNotes', 'Read a section of the person’s notes')]];
      }
      return [id ? toolNames(t, [id], catalog, language) : []];
    }
    case 'write-result':
      return [step.name ? [step.name] : [], text(step.template)];
    default:
      return [];
  }
}

/**
 * The line of a step, as parts: strings, and `{ value }` for the name of a
 * value. Empty when the step says nothing yet.
 *
 * @param {Function} t
 * @param {Object} step
 * @param {{workflow: Object, stepsById: Map<string, Object>, language: string,
 *   catalog?: Object}} context
 * @returns {Array<string|{value: string}>}
 */
export function stepSummary(t, step, context) {
  return groupsOf(t, step, context)
    .map(parts => parts.filter(Boolean))
    .filter(parts => parts.length > 0)
    .flatMap((parts, index) => (index ? [' · ', ...parts] : parts));
}
