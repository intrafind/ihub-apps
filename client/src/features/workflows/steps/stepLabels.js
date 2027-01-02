// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { getLocalizedContent } from '../../../utils/localizeContent';

/**
 * The words of the ten steps of a version 2 workflow: the name of each kind
 * and a short line per option, for the outline of a workflow and its run view.
 * Every text is a `workflows.steps.*` key, in en and de.
 *
 * @module features/workflows/steps/stepLabels
 */

/** The kinds a version 2 workflow has, in the order the editor offers them. */
export const STEP_KINDS = Object.freeze([
  'start',
  'agent-step',
  'find-documents',
  'extract',
  'for-each',
  'check',
  'ask-person',
  'branch',
  'action',
  'write-result'
]);

/** The name of each kind, in English: the fallback of its key. */
const KIND_NAMES = Object.freeze({
  start: 'Start',
  'agent-step': 'Agent step',
  'find-documents': 'Find documents',
  extract: 'Extract data',
  'for-each': 'For each',
  check: 'Check',
  'ask-person': 'Ask a person',
  branch: 'Branch',
  action: 'Action',
  'write-result': 'Write result'
});

/** `find-documents` → `findDocuments`: the key segment of a kind. */
export function kindKeyOf(kind) {
  return String(kind || '').replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

/**
 * The name of a kind in the reader's language.
 *
 * @param {Function} t
 * @param {string} kind
 * @returns {string}
 */
export function stepKindLabel(t, kind) {
  if (typeof kind !== 'string' || !kind) return '';
  return t(`workflows.steps.kinds.${kindKeyOf(kind)}`, KIND_NAMES[kind] || kind);
}

/**
 * The title of a step: its own in the reader's language, else the name of its kind.
 *
 * @param {Function} t
 * @param {Object} step
 * @param {string} language
 * @returns {string}
 */
export function stepTitle(t, step, language) {
  return getLocalizedContent(step?.title, language) || stepKindLabel(t, step?.kind) || step?.id;
}

/**
 * The name of one output of a step. Ask a person gives the text as approved
 * beside the answer, so the two need different words.
 *
 * @param {Function} t
 * @param {Object} step
 * @param {string} output - Such as `documents`.
 * @returns {string}
 */
export function outputName(t, step, output) {
  const key = step?.kind === 'ask-person' && output === 'text' ? 'approvedText' : output;
  return t(`workflows.stepEditor.outputs.${key}`, output);
}

/**
 * What a reference reads, in words (`input.topic` → "Input “topic”"), "Find documents → documents",
 * "the item". The reference itself when it is none of those.
 *
 * @param {Function} t
 * @param {string} reference - Such as `steps.find.output.documents`.
 * @param {Map<string, Object>} stepsById
 * @param {string} language
 * @returns {string}
 */
export function referenceLabel(t, reference, stepsById, language) {
  if (typeof reference !== 'string') return '';
  const parts = reference.split('.');
  if (parts[0] === 'input' && parts[1]) {
    return t('workflows.steps.ref.input', 'Input “{{name}}”', { name: parts[1] });
  }
  if (parts[0] === 'previous' && parts[1]) {
    const result = referenceLabel(t, ['steps', ...parts.slice(1)].join('.'), stepsById, language);
    return t('workflows.steps.ref.previous', '{{result}}, from the round before', { result });
  }
  if (['number', 'total', 'round'].includes(reference)) {
    return t(`workflows.stepEditor.picker.${reference}`, reference);
  }
  if (parts[0] === 'steps' && parts[1]) {
    const step = stepsById.get(parts[1]);
    const rest = parts.slice(parts[2] === 'output' ? 3 : 2).join('.');
    const title = step ? stepTitle(t, step, language) : parts[1];
    return rest
      ? t('workflows.steps.ref.stepField', '{{step}} → {{field}}', { step: title, field: rest })
      : t('workflows.steps.ref.step', 'The result of {{step}}', { step: title });
  }
  if (parts[0] === 'chat' && parts[1]) {
    const part = t(`workflows.steps.ref.chat.${parts[1]}`, parts[1]);
    return parts.length > 2
      ? t('workflows.steps.ref.chatField', 'The chat → {{part}} → {{field}}', {
          part,
          field: parts.slice(2).join('.')
        })
      : t('workflows.steps.ref.chatPart', 'The chat → {{part}}', { part });
  }
  if (parts[0] === 'item') {
    return parts.length > 1
      ? t('workflows.steps.ref.itemField', 'The item → {{field}}', {
          field: parts.slice(1).join('.')
        })
      : t('workflows.steps.ref.item', 'The item');
  }
  return reference;
}

/** A value that is a reference `{ ref }`, a fixed value or a list of them, in words. */
function valueLabel(t, value, stepsById, language) {
  if (Array.isArray(value)) {
    return value.map(entry => valueLabel(t, entry, stepsById, language)).join(', ');
  }
  if (value && typeof value === 'object' && typeof value.ref === 'string') {
    return referenceLabel(t, value.ref, stepsById, language);
  }
  return value === null || value === undefined ? '' : String(value);
}

/** One option line: its label key and English fallback, and its value. */
function option(t, key, fallback, value) {
  return { key, label: t(`workflows.steps.options.${key}`, fallback), value };
}

/**
 * The options of a step that a reader needs to know what it does, each as
 * `{ key, label, value }`, in the order the editor shows them. Options left
 * at their default are left out.
 *
 * @param {Function} t
 * @param {Object} step
 * @param {Map<string, Object>} stepsById
 * @param {string} language
 * @returns {Array<{key: string, label: string, value: string}>}
 */
export function stepOptionsOf(t, step, stepsById, language) {
  const lines = [];
  const ref = reference => referenceLabel(t, reference, stepsById, language);
  const yes = t('workflows.steps.values.yes', 'Yes');
  const onItemError = mode =>
    mode === 'skip'
      ? t('workflows.steps.values.onItemErrorSkip', 'Note it and go on')
      : t('workflows.steps.values.onItemErrorFail', 'Stop the workflow');
  if (typeof step?.model === 'string') lines.push(option(t, 'model', 'Model', step.model));
  switch (step?.kind) {
    case 'start': {
      const inputs = Object.entries(step.inputs || {}).map(
        ([name, input]) => getLocalizedContent(input?.label, language) || name
      );
      if (inputs.length) lines.push(option(t, 'inputs', 'Asks for', inputs.join(', ')));
      break;
    }
    case 'agent-step':
      if (step.tools?.length) lines.push(option(t, 'tools', 'Can use', step.tools.join(', ')));
      if (step.skills?.length) {
        lines.push(option(t, 'skills', 'Works with', step.skills.join(', ')));
      }
      if (step.outputSchema) lines.push(option(t, 'outputSchema', 'Returns data', yes));
      if (step.freshContext) lines.push(option(t, 'freshContext', 'Runs on its own', yes));
      break;
    case 'find-documents':
      lines.push(option(t, 'source', 'Searches in', step.source));
      if (step.search) {
        lines.push(
          option(t, 'search', 'Within the search', valueLabel(t, step.search, stepsById, language))
        );
      }
      if (step.queries?.length) {
        lines.push(
          option(t, 'queries', 'Searches for', valueLabel(t, step.queries, stepsById, language))
        );
      }
      if (step.limit) lines.push(option(t, 'limit', 'At most', String(step.limit)));
      if (step.content && step.content !== 'none') {
        lines.push(
          option(
            t,
            'content',
            'Reads',
            step.content === 'full'
              ? t('workflows.steps.values.contentFull', 'The whole text')
              : step.content === 'on-demand'
                ? t(
                    'workflows.steps.values.contentOnDemand',
                    'The whole text, one document at a time'
                  )
                : t('workflows.steps.values.contentSnippet', 'A snippet')
          )
        );
      }
      if (step.refine) {
        lines.push(option(t, 'refine', 'Search rounds', String(step.refine.maxRounds)));
      }
      break;
    case 'extract':
      lines.push(option(t, 'documents', 'Reads', ref(step.documents)));
      if (step.limit) lines.push(option(t, 'limit', 'At most', String(step.limit)));
      if (step.onItemError) {
        lines.push(option(t, 'onItemError', 'If one fails', onItemError(step.onItemError)));
      }
      break;
    case 'for-each':
      lines.push(option(t, 'items', 'Goes through', ref(step.items)));
      if (step.limit) lines.push(option(t, 'limit', 'At most', String(step.limit)));
      if (step.parallel > 1) {
        lines.push(option(t, 'parallel', 'At the same time', String(step.parallel)));
      }
      lines.push(option(t, 'onItemError', 'If one fails', onItemError(step.onItemError)));
      if (step.retries) lines.push(option(t, 'retries', 'Tries again', String(step.retries)));
      if (step.collect) lines.push(option(t, 'collect', 'Collects', ref(step.collect)));
      if (step.repeat) {
        lines.push(option(t, 'repeat', 'Rounds per item, at most', String(step.repeat.maxRounds)));
      }
      break;
    case 'check':
      lines.push(option(t, 'target', 'Checks', ref(step.target)));
      lines.push(
        option(
          t,
          'criteria',
          'Criteria',
          (step.criteria || [])
            .map(entry => (typeof entry === 'string' ? entry : entry.text))
            .join('; ')
        )
      );
      if (step.rounds) lines.push(option(t, 'rounds', 'Revisions', String(step.rounds)));
      break;
    case 'ask-person': {
      const answer = step.answer || 'text';
      lines.push(
        option(
          t,
          'answer',
          'Answer',
          answer === 'choice'
            ? t('workflows.steps.values.answerChoice', 'A choice')
            : answer === 'confirm'
              ? t('workflows.steps.values.answerConfirm', 'Yes or no')
              : answer === 'review'
                ? t('workflows.steps.values.answerReview', 'A text to approve')
                : t('workflows.steps.values.answerText', 'Free text')
        )
      );
      if (answer === 'choice' && step.options?.length) {
        lines.push(
          option(
            t,
            'choices',
            'Choices',
            step.options
              .map(entry => getLocalizedContent(entry.label, language) || entry.value)
              .join(', ')
          )
        );
      }
      break;
    }
    case 'branch': {
      const titles = ids =>
        (ids || [])
          .map(id => (stepsById.get(id) ? stepTitle(t, stepsById.get(id), language) : id))
          .join(', ');
      lines.push(option(t, 'ifTrue', 'If yes', titles(step.ifTrue)));
      if (step.ifFalse?.length) lines.push(option(t, 'ifFalse', 'If no', titles(step.ifFalse)));
      break;
    }
    case 'action':
      lines.push(option(t, 'action', 'Does', step.action));
      if (step.onError === 'empty') {
        lines.push(
          option(
            t,
            'onError',
            'If it fails',
            t('workflows.steps.values.onErrorEmpty', 'Go on without a result')
          )
        );
      }
      break;
    case 'write-result':
      lines.push(option(t, 'name', 'File', step.name));
      if (step.format) lines.push(option(t, 'format', 'Format', step.format));
      break;
    default:
      break;
  }
  return lines.filter(line => line.value);
}
