// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { stepTitle } from '../../steps/stepLabels';
import { listOf } from './stepListModel';
import {
  PICKED_SEARCH_LIMIT,
  SIMPLE_FIND_LIMIT,
  readsOfSimpleStep,
  simpleKindKey
} from './simpleSteps';
import {
  EMPTY_STEP_CATALOG,
  READ_NOTES_ACTION,
  integrationsOfCatalog,
  modelOptions,
  normalizeActionId,
  parametersOfAction
} from './stepCatalog';
import {
  isDocumentsChoice,
  isInputOfType,
  isListChoice,
  TEMPLATE_WORDS,
  missingValuesOf,
  renameInText,
  schemaOfReference
} from './stepValues';
import { freeName, localText, setField, withLocalText } from './stepText';
import { quotePathsOf } from './fieldSchemas';
import ActionInputs from './ActionInputs';
import NameField from './NameField';
import SchemaFields from './SchemaFields';
import StartInputs from './StartInputs';
import StepCondition from './StepCondition';
import StepResultPicker from './StepResultPicker';
import StepTextWithValues from './StepTextWithValues';
import StepToolsPicker from './StepToolsPicker';
import {
  CheckboxField,
  FIELD_LABEL_CLASS,
  ListField,
  NumberField,
  SelectField,
  TextField
} from './stepFields';

/**
 * The form of one step of a version 2 workflow, per kind: the fields a step
 * needs first, then a collapsed "Options" section. A reference is picked with
 * {@link StepResultPicker}, never typed. Shared by the step list (PR 69) and
 * the flow editor (PR 69a).
 *
 * @module features/workflows/editor/steps/StepForm
 */

/** The Start inputs of one type (`search`, `project`), as `[name, input]`. */
function startInputsOfType(workflow, type) {
  const start = (workflow?.steps || []).find(entry => entry.kind === 'start');
  return Object.entries(start?.inputs || {}).filter(([, input]) => input?.type === type);
}

/** The value of "Where should it look?" that names a project input. */
const PROJECT_CHOICE = 'project:';

/** Whether a stored value is a reference: `{ ref }`, or a plain string where only references are stored. */
function isRefValue(value, plain) {
  return plain ? typeof value === 'string' : !!value && typeof value === 'object' && 'ref' in value;
}

/** A fixed value as text, and back in the type it had. */
function fixedText(value) {
  if (typeof value === 'string') return value;
  return value === undefined ? '' : JSON.stringify(value);
}
function fixedFromText(text, old) {
  if (typeof old === 'string' || old === undefined) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Named values a step uses: the result of a step, or a fixed value. Write
 * result stores a plain reference, the other kinds `{ ref }` or the fixed
 * value itself. A row the person does not touch is written back exactly as it
 * was.
 *
 * @param {Object} props
 * @param {Object} props.step
 * @param {(step: Object) => void} props.onChange
 * @param {Function} props.pick - Renders a result picker.
 * @param {string} [props.field='variables']
 * @param {boolean} [props.plain=false]
 * @param {string|string[]} [props.textField] - The text or texts that use the values: a new name is written there
 *   too, and values are added with "Insert a value" at the text, not here.
 * @param {string[]} [props.hidden] - Names shown elsewhere in the form.
 * @param {string} [props.label]
 * @param {string} [props.hint]
 */
function VariablesField({
  step,
  onChange,
  field = 'variables',
  pick,
  plain = false,
  textField,
  hidden = [],
  label,
  hint
}) {
  const { t } = useTranslation();
  const all = Object.entries(step[field] || {});
  const kept = all.filter(([name]) => hidden.includes(name));
  const entries = all.filter(([name]) => !hidden.includes(name));
  if (!entries.length && (textField || hidden.length)) return null;
  // A name typed letter by letter must not pass through one the text uses for something else.
  const textFields = [textField].flat().filter(name => name && step[name] !== undefined);
  const reserved = textField
    ? [...TEMPLATE_WORDS, ...textFields.flatMap(name => missingValuesOf(step[name], step[field]))]
    : [];
  const write = rows => {
    const next = Object.fromEntries([...kept, ...rows]);
    onChange(setField(step, field, Object.keys(next).length ? next : undefined));
  };
  const rename = (from, to) => {
    const values = Object.fromEntries(
      all.map(([name, value]) => [name === from ? to : name, value])
    );
    onChange({
      ...step,
      [field]: values,
      ...Object.fromEntries(textFields.map(name => [name, renameInText(step[name], from, to)]))
    });
  };
  return (
    <ListField
      label={label ?? t('workflows.stepEditor.fields.variables', 'Values it uses')}
      hint={hint}
      items={entries}
      onChange={write}
      newItem={() => [
        freeName(
          'value',
          all.map(([name]) => name)
        ),
        plain ? '' : { ref: '' }
      ]}
      addLabel={textField ? null : t('workflows.stepEditor.addVariable', 'Add a value')}
      renderRow={([name, value], change, index) => {
        const isRef = isRefValue(value, plain);
        const refOf = plain ? value : value?.ref;
        // A result is what most values are: only a fixed value shows how it is given.
        const showKind = !plain && !(textField && isRef);
        return (
          <div
            className={`grid grid-cols-1 gap-2 ${showKind ? 'sm:grid-cols-[1fr_10rem_1fr]' : 'sm:grid-cols-2'}`}
          >
            <NameField
              label={t('workflows.stepEditor.fields.variableName', 'Name {{number}}', {
                number: index + 1
              })}
              name={name}
              others={[...all.map(([other]) => other), ...reserved].filter(other => other !== name)}
              onRename={next => rename(name, next)}
            />
            {showKind && (
              <SelectField
                label={t('workflows.stepEditor.fields.valueKind', 'Entry {{number}}', {
                  number: index + 1
                })}
                value={isRef ? 'ref' : 'text'}
                options={[
                  ['text', t('workflows.stepEditor.valueKinds.text', 'Text')],
                  ['ref', t('workflows.stepEditor.valueKinds.ref', 'Result of a step')]
                ]}
                onChange={kind => change([name, kind === 'ref' ? { ref: '' } : ''])}
              />
            )}
            {isRef || plain ? (
              pick(
                t('workflows.stepEditor.fields.variableValue', 'Value {{number}}', {
                  number: index + 1
                }),
                refOf || '',
                next => change([name, plain ? next : { ref: next }])
              )
            ) : (
              <TextField
                label={t('workflows.stepEditor.fields.variableValue', 'Value {{number}}', {
                  number: index + 1
                })}
                value={fixedText(value)}
                onChange={text => change([name, fixedFromText(text, value)])}
              />
            )}
          </div>
        );
      }}
    />
  );
}

/** A list of fixed texts and step results, such as the searches of Find documents. */
function ValueListField({ label, items, onChange, pick, addLabel }) {
  const { t } = useTranslation();
  return (
    <ListField
      label={label}
      items={items}
      onChange={onChange}
      newItem={() => ''}
      addLabel={addLabel}
      renderRow={(entry, change, index) => {
        const isRef = entry && typeof entry === 'object';
        return (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr]">
            <SelectField
              label={t('workflows.stepEditor.fields.valueKind', 'Entry {{number}}', {
                number: index + 1
              })}
              value={isRef ? 'ref' : 'text'}
              options={[
                ['text', t('workflows.stepEditor.valueKinds.text', 'Text')],
                ['ref', t('workflows.stepEditor.valueKinds.ref', 'Result of a step')]
              ]}
              onChange={kind => change(kind === 'ref' ? { ref: '' } : '')}
            />
            {isRef ? (
              pick(t('workflows.stepEditor.fields.value', 'Value'), entry.ref, ref =>
                change({ ref })
              )
            ) : (
              <TextField
                label={t('workflows.stepEditor.fields.value', 'Value')}
                value={entry}
                onChange={change}
              />
            )}
          </div>
        );
      }}
    />
  );
}

/** The steps a Branch arm runs: a choice among the steps below the Branch in its list. */
function ArmField({ label, step, field, workflow, onChange }) {
  const { t, i18n } = useTranslation();
  const list = listOf(workflow.steps, step.parent ?? null);
  const below = list.slice(list.findIndex(entry => entry.id === step.id) + 1);
  const other = field === 'ifTrue' ? 'ifFalse' : 'ifTrue';
  const chosen = new Set(step[field] || []);
  if (!below.length) {
    // Said once, not under each of the two arms.
    if (field === 'ifFalse') return null;
    return (
      <p className="text-xs text-fg-muted">
        {t(
          'workflows.stepEditor.hints.armEmpty',
          'Add the steps this Branch chooses between below it first.'
        )}
      </p>
    );
  }
  return (
    <fieldset>
      <legend className={FIELD_LABEL_CLASS}>{label}</legend>
      <div className="space-y-1">
        {below.map(entry => (
          <CheckboxField
            key={entry.id}
            label={stepTitle(t, entry, i18n.language)}
            value={chosen.has(entry.id)}
            onChange={on => {
              const ids = below
                .map(candidate => candidate.id)
                .filter(id => (id === entry.id ? on : chosen.has(id)));
              // An empty true arm stays an empty list; an empty false arm is left out.
              const emptyArm = field === 'ifTrue' ? [] : undefined;
              let next = setField(step, field, ids.length ? ids : emptyArm);
              if (on && (step[other] || []).includes(entry.id)) {
                const rest = step[other].filter(id => id !== entry.id);
                next = setField(next, other, rest.length || other === 'ifTrue' ? rest : undefined);
              }
              onChange(next);
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The model of a step: the default one or one of the list. A model that is
 * not in the list (switched off, removed) stays until another is picked.
 */
function ModelField({ label, value, onChange, models }) {
  const { t, i18n } = useTranslation();
  const options = modelOptions(models, i18n.language);
  // Model ids compare without case, as on the server.
  const listed = options.find(([id]) => id.toLowerCase() === String(value || '').toLowerCase());
  const unlisted =
    value && !listed
      ? [
          [
            value,
            models === null
              ? value
              : t('workflows.stepEditor.notAvailable', '{{name}} (not available)', { name: value })
          ]
        ]
      : [];
  return (
    <SelectField
      label={label}
      value={listed ? listed[0] : value}
      onChange={onChange}
      options={[
        ['', t('workflows.stepEditor.defaultModel', 'Default model of the installation')],
        ...unlisted,
        ...options
      ]}
    />
  );
}

/**
 * The action an Action step calls, grouped by integration. A personal
 * workflow cannot read the person's notes, and says when no action is allowed.
 */
function ActionField({ label, value, onChange, tools, personal = false }) {
  const { t, i18n } = useTranslation();
  const integrations = integrationsOfCatalog(tools, i18n.language);
  const readNotes = [
    READ_NOTES_ACTION,
    t('workflows.stepEditor.readNotes', 'Read a section of the person’s notes')
  ];
  const picked = normalizeActionId(value);
  const listed =
    picked === READ_NOTES_ACTION ||
    integrations.some(entry => entry.actions.some(action => action.value === picked));
  const unlisted =
    value && !listed
      ? [
          [
            value,
            tools === null
              ? value
              : t('workflows.stepEditor.notAvailable', '{{name}} (not available)', { name: value })
          ]
        ]
      : [];
  return (
    <SelectField
      label={label}
      required
      value={listed ? picked : value}
      onChange={onChange}
      options={[
        ['', t('workflows.stepEditor.chooseAction', 'Choose an action…')],
        ...unlisted,
        ...(personal && picked !== READ_NOTES_ACTION ? [] : [readNotes])
      ]}
      hint={
        personal && tools !== null && !integrations.length
          ? t(
              'workflows.stepEditor.hints.noActions',
              'Your administrator has not allowed any action for personal workflows, or you may not use the connected systems.'
            )
          : integrations.flatMap(entry => entry.actions).find(entry => entry.value === picked)
              ?.description || undefined
      }
      groups={integrations.map(entry => ({
        id: entry.id,
        label: entry.name,
        options: entry.actions.map(action => [
          action.value,
          // The closed list shows only this text, so it names the integration too.
          `${entry.name}: ${action.name}`
        ])
      }))}
    />
  );
}

/**
 * An Action step with another action. Values for inputs the new action also
 * has stay; the others belonged to the old one.
 */
function withAction(step, action, tools) {
  const next = setField(step, 'action', action);
  const parameters = parametersOfAction(tools, action);
  if (!parameters || !step.with) return next;
  const known = parameters.properties || {};
  const kept = Object.entries(step.with).filter(([name]) => Object.hasOwn(known, name));
  return setField(next, 'with', kept.length ? Object.fromEntries(kept) : undefined);
}

/** The collapsed section with the fields most steps leave as they are. */
function Options({ children }) {
  const { t } = useTranslation();
  return (
    <details className="rounded-control border border-line p-2">
      <summary className="cursor-pointer text-sm font-medium text-fg-secondary">
        {t('workflows.stepEditor.options', 'Options')}
      </summary>
      <div className="mt-2 space-y-3">{children}</div>
    </details>
  );
}

/**
 * Who answers an Ask a person step: the groups whose members answer it from
 * their approvals queue (Activity page). None ticked: the person the run runs
 * for. Only in an admin workflow, which passes the groups it may pick from; a
 * personal workflow cannot ask a group.
 *
 * @param {Object} props
 * @param {string[]|undefined} props.value - The step's `approvers`
 * @param {(groups: string[]|undefined) => void} props.onChange
 * @param {Array<{id: string, name?: string}>} props.groups - The groups to pick from
 */
function ApproversField({ value, onChange, groups }) {
  const { t } = useTranslation();
  const selected = Array.isArray(value) ? value : [];
  // A group that is named but no longer defined stays visible, so it can be taken off.
  const known = new Set(groups.map(group => group.id));
  const rows = [...groups, ...selected.filter(id => !known.has(id)).map(id => ({ id }))];
  const toggle = (id, on) => {
    const next = on ? [...selected, id] : selected.filter(entry => entry !== id);
    onChange(next.length > 0 ? next : undefined);
  };
  return (
    <fieldset className="space-y-1" data-testid="step-approvers">
      <legend className="text-sm font-medium text-fg">
        {t('workflows.stepEditor.fields.approvers', 'Who answers')}
      </legend>
      <p className="text-xs text-fg-tertiary">
        {selected.length === 0
          ? t('workflows.stepEditor.approversEmpty', 'The person the workflow runs for answers.')
          : t(
              'workflows.stepEditor.hints.approvers',
              'Members of the ticked groups answer instead. The question waits for them under Activity → Waiting for your answer. The person who started the run answers only as a member of one of these groups.'
            )}
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {rows.map(group => (
          <CheckboxField
            key={group.id}
            label={group.name && group.name !== group.id ? `${group.name} (${group.id})` : group.id}
            value={selected.includes(group.id)}
            onChange={on => toggle(group.id, on)}
          />
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The form of one step.
 *
 * @param {Object} props
 * @param {Object} props.step
 * @param {Object} props.workflow - The whole workflow, for what the step can use.
 * @param {Array<Object>} props.choices - From `valueChoicesFor(workflow, step.id)`.
 * @param {(step: Object) => void} props.onChange - Receives the whole step.
 * @param {boolean} [props.simple=false] - A personal workflow's simple view: Find documents, For
 *   each and the Agent steps in words, their references written by the editor.
 * @param {boolean} [props.report=false] - The step is a Write a report step (simple view only).
 * @param {Array<{id: string, name?: string}>|null} [props.approverGroups] - The groups an Ask a
 *   person step may name as who answers; null leaves the field out (a personal workflow).
 * @param {{models: Object[]|null, tools: Object[]|null, modelChoice?: boolean,
 *   personal?: boolean}} [props.catalog] -
 *   The models and tools to pick from (`useStepCatalog`). `modelChoice: false`: this person may
 *   not choose a model, so the field shows only where a step already names one. `personal: true`:
 *   the tools are the actions this person may use in a personal workflow.
 */
function StepForm({
  step,
  workflow,
  choices,
  onChange,
  simple = false,
  report = false,
  approverGroups = null,
  catalog = EMPTY_STEP_CATALOG
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const stepsById = new Map(workflow.steps.map(entry => [entry.id, entry]));
  const set = (field, value) => onChange(setField(step, field, value));
  const label = (key, fallback) => t(`workflows.stepEditor.fields.${key}`, fallback);
  const hint = (key, fallback) => t(`workflows.stepEditor.hints.${key}`, fallback);
  // `only` leaves out the choices that cannot fit the field.
  const pick = (pickLabel, value, change, { only, ...extra } = {}) => (
    <StepResultPicker
      label={pickLabel}
      value={value}
      onChange={change}
      choices={only ? choices.filter(choice => only(choice)) : choices}
      stepsById={stepsById}
      {...extra}
    />
  );
  // `labelKey` names the label where one field reads differently per kind.
  const text = (field, fallback, { labelKey = field, ...extra } = {}) => (
    <TextField
      label={label(labelKey, fallback)}
      value={step[field]}
      onChange={v => set(field, v)}
      {...extra}
    />
  );
  const number = (field, fallback, min, max, labelKey = field) => (
    <NumberField
      label={label(labelKey, fallback)}
      value={step[field]}
      min={min}
      max={max}
      onChange={v => set(field, v)}
    />
  );
  const onItemError = (
    <SelectField
      label={label('onItemError', 'If one item fails')}
      value={step.onItemError || 'fail'}
      options={[
        ['fail', t('workflows.steps.values.onItemErrorFail', 'Stop the workflow')],
        ['skip', t('workflows.steps.values.onItemErrorSkip', 'Note it and go on')]
      ]}
      onChange={v => set('onItemError', v === 'fail' ? undefined : v)}
    />
  );
  const model = (catalog.modelChoice !== false || step.model) && (
    <ModelField
      label={label('model', 'Model')}
      value={step.model}
      onChange={v => set('model', v)}
      models={catalog.models}
    />
  );
  /** A text with "Insert a value", and below it the values it uses. */
  const textWithValues = (field, fallback, { labelKey = field, plain = false, ...extra } = {}) => (
    <>
      <StepTextWithValues
        step={step}
        field={field}
        label={label(labelKey, fallback)}
        onChange={onChange}
        choices={choices}
        stepsById={stepsById}
        plain={plain}
        {...extra}
      />
      <VariablesField step={step} onChange={onChange} pick={pick} plain={plain} textField={field} />
    </>
  );
  const isProject = choice => isInputOfType(workflow, choice, 'project');
  const isSearch = choice => isInputOfType(workflow, choice, 'search');

  /** What a simple step reads, in words. */
  const readsLine = () => {
    const words = readsOfSimpleStep(step).map(reference => {
      const [root, id] = reference.split('.');
      if (root === 'input') {
        return t('workflows.simpleSteps.reads.input', 'what is entered for “{{name}}”', {
          name: id
        });
      }
      if (root === 'item') return t('workflows.simpleSteps.reads.entry', 'the current entry');
      const source = stepsById.get(id);
      if (!source) return id;
      const key = simpleKindKey(workflow, source);
      const name =
        localText(source.title, language) ||
        (key ? t(`workflows.simpleSteps.kinds.${key}`) : stepTitle(t, source, language));
      return t('workflows.simpleSteps.reads.step', '“{{name}}”', { name });
    });
    return (
      <p className="text-xs text-fg-muted" data-testid="simple-step-reads">
        {words.length
          ? t('workflows.simpleSteps.reads.list', 'Uses: {{list}}.', { list: words.join(', ') })
          : t('workflows.simpleSteps.reads.none', 'Uses the answers of the steps above, if any.')}
      </p>
    );
  };

  /** The fields of the simple view, or null for a kind it shows in full. */
  const simpleFields = () => {
    switch (step.kind) {
      case 'agent-step':
        return (
          <>
            <TextField
              label={
                report
                  ? t('workflows.simpleSteps.fields.report', 'What should the report contain?')
                  : t('workflows.simpleSteps.fields.task', 'What should the assistant do?')
              }
              rows={5}
              required
              value={step.instructions}
              onChange={v => set('instructions', v)}
            />
            {readsLine()}
            {model && <Options>{model}</Options>}
          </>
        );
      case 'find-documents': {
        const query = step.queries?.[0];
        const searches = startInputsOfType(workflow, 'search');
        const projects = startInputsOfType(workflow, 'project');
        const picked = typeof step.search?.ref === 'string' ? step.search.ref : '';
        const inProject =
          step.source === 'project' && typeof step.project?.ref === 'string'
            ? step.project.ref
            : '';
        const where = picked || (inProject ? `${PROJECT_CHOICE}${inProject}` : 'words');
        const nameOf = (name, input) => localText(input.label, language) || name;
        // Back to iFinder: no project, no picked search.
        const inIfinder = next =>
          setField(
            setField(setField(next, 'project', undefined), 'source', 'ifinder'),
            'search',
            undefined
          );
        const chooseWhere = v => {
          if (!v || v === 'words') {
            onChange(setField(inIfinder(step), 'limit', SIMPLE_FIND_LIMIT));
          } else if (v.startsWith(PROJECT_CHOICE)) {
            const ref = v.slice(PROJECT_CHOICE.length);
            onChange(
              setField(
                setField(
                  setField(setField(step, 'search', undefined), 'source', 'project'),
                  'project',
                  {
                    ref
                  }
                ),
                'limit',
                PICKED_SEARCH_LIMIT
              )
            );
          } else {
            onChange(
              setField(
                setField(setField(inIfinder(step), 'search', { ref: v }), 'queries', undefined),
                'limit',
                PICKED_SEARCH_LIMIT
              )
            );
          }
        };
        return (
          <>
            {(searches.length > 0 || projects.length > 0 || picked || inProject) && (
              <SelectField
                label={t('workflows.simpleSteps.fields.lookIn', 'Where should it look?')}
                hint={
                  picked
                    ? t(
                        'workflows.simpleSteps.hints.lookInSearch',
                        'It goes through every document of the search picked at the start, up to 1,000.'
                      )
                    : inProject
                      ? t(
                          'workflows.simpleSteps.hints.lookInProject',
                          'It searches the documents of the project picked at the start. Without search words it goes through all of them, up to 1,000.'
                        )
                      : undefined
                }
                value={where}
                options={[
                  ['words', t('workflows.simpleSteps.values.lookForWords', 'Search for words')],
                  ...searches.map(([name, input]) => [
                    `input.${name}`,
                    t('workflows.simpleSteps.values.lookInSearch', 'In the search “{{name}}”', {
                      name: nameOf(name, input)
                    })
                  ]),
                  ...projects.map(([name, input]) => [
                    `${PROJECT_CHOICE}input.${name}`,
                    t('workflows.simpleSteps.values.lookInProject', 'In the project “{{name}}”', {
                      name: nameOf(name, input)
                    })
                  ])
                ]}
                onChange={chooseWhere}
              />
            )}
            {!picked && (
              <TextField
                label={t('workflows.simpleSteps.fields.lookFor', 'What should it look for?')}
                hint={
                  inProject
                    ? t(
                        'workflows.simpleSteps.hints.lookForInProject',
                        'Search words. Leave it empty to go through every document of the project.'
                      )
                    : t(
                        'workflows.simpleSteps.hints.lookFor',
                        'Search words, as you would type them into the search.'
                      )
                }
                required={!inProject}
                value={typeof query === 'string' ? query : ''}
                onChange={v => {
                  const rest = (step.queries || []).slice(1);
                  if (!inProject) return set('queries', [v, ...rest]);
                  // In a project an empty field means every document.
                  const next = v ? [v, ...rest] : rest;
                  return set('queries', next.length ? next : undefined);
                }}
              />
            )}
            <Options>
              {number('limit', 'At most this many documents', 1, 10000, 'limitDocuments')}
            </Options>
          </>
        );
      }
      case 'for-each':
        return (
          <>
            {step.items ? (
              readsLine()
            ) : (
              <p className="text-sm text-warning" data-testid="simple-for-each-missing">
                {t(
                  'workflows.simpleSteps.hints.forEachNothing',
                  'Add a step above it that finds documents, or a Start input that is a list.'
                )}
              </p>
            )}
            <Options>
              {number('limit', 'At most this many entries', 1, 1000, 'limitEntries')}
              {onItemError}
            </Options>
          </>
        );
      default:
        return null;
    }
  };

  const parameters = step.kind === 'action' ? parametersOfAction(catalog.tools, step.action) : null;

  const fields = () => {
    if (simple) {
      const shown = simpleFields();
      if (shown) return shown;
    }
    switch (step.kind) {
      case 'start':
        return <StartInputs step={step} onChange={onChange} />;
      case 'agent-step':
        return (
          <>
            {textWithValues('instructions', 'What the step does', { labelKey: 'task' })}
            <Options>
              {text('system', 'Role of the model', { rows: 3 })}
              {model}
              <StepToolsPicker
                label={label('tools', 'Tools it may use')}
                tools={step.tools}
                catalog={catalog.tools}
                onChange={v => set('tools', v)}
              />
              <CheckboxField
                label={label('freshContext', 'Run on its own, with a fresh context')}
                value={step.freshContext}
                onChange={v => set('freshContext', v || undefined)}
              />
              <SchemaFields
                label={label('outputSchema', 'Fields it returns')}
                hint={hint(
                  'outputSchema',
                  'Without fields the step returns a text. With fields, later steps can use each one.'
                )}
                value={step.outputSchema}
                onChange={v => set('outputSchema', v)}
              />
            </Options>
          </>
        );
      case 'find-documents':
        return (
          <>
            <SelectField
              label={label('source', 'Where to search')}
              required
              value={step.source}
              options={[
                ['ifinder', 'iFinder'],
                ['project', t('workflows.stepEditor.sources.project', 'A project')],
                ...(step.source && !['ifinder', 'project'].includes(step.source)
                  ? [
                      [
                        step.source,
                        t('workflows.stepEditor.notAvailable', '{{name}} (not available)', {
                          name: step.source
                        })
                      ]
                    ]
                  : [])
              ]}
              onChange={v =>
                // Each source has its own field: a picked search is one of iFinder.
                onChange(
                  setField(
                    setField(step, 'source', v),
                    v === 'project' ? 'search' : 'project',
                    undefined
                  )
                )
              }
            />
            {step.source === 'project' &&
              pick(
                label('project', 'The project to search'),
                typeof step.project?.ref === 'string' ? step.project.ref : '',
                v => set('project', v ? { ref: v } : undefined),
                {
                  only: isProject,
                  // A project named in the file: kept until another one is picked.
                  empty:
                    typeof step.project === 'string' && step.project
                      ? t('workflows.stepEditor.fixedProject', 'The project “{{name}}”', {
                          name: step.project
                        })
                      : choices.some(isProject)
                        ? t('workflows.stepEditor.chooseProject', 'Choose a project input…')
                        : t(
                            'workflows.stepEditor.noProjectInput',
                            'The Start step asks for no project yet'
                          ),
                  hint: hint(
                    'project',
                    'A Start input of type “Project”. Without searches below, the step goes through every document of the project.'
                  )
                }
              )}
            {step.source !== 'project' &&
              (choices.some(isSearch) || step.search) &&
              pick(
                label('search', 'Within a picked search'),
                // A reference is `{ ref }` here: a plain string would be a fixed query.
                typeof step.search?.ref === 'string' ? step.search.ref : '',
                v => set('search', v ? { ref: v } : undefined),
                {
                  only: isSearch,
                  empty:
                    typeof step.search === 'string' && step.search
                      ? step.search
                      : t('workflows.stepEditor.noSearch', 'No, only the searches below'),
                  hint: hint(
                    'search',
                    'A Start input of type “iFinder search”. The step goes through every document it finds, up to “At most this many documents”; the searches below run as well.'
                  )
                }
              )}
            <ValueListField
              label={label('queries', 'What to search for')}
              items={step.queries || []}
              onChange={v => set('queries', v)}
              pick={pick}
              addLabel={t('workflows.stepEditor.addQuery', 'Add a search')}
            />
            <Options>
              {number('limit', 'At most this many documents', 1, 10000, 'limitDocuments')}
              <SelectField
                label={label('content', 'What to read of each document')}
                value={step.content || 'snippet'}
                options={[
                  [
                    'none',
                    t('workflows.stepEditor.contentValues.none', 'Only the title and the link')
                  ],
                  ['snippet', t('workflows.steps.values.contentSnippet', 'A snippet')],
                  ['full', t('workflows.steps.values.contentFull', 'The whole text')]
                ]}
                onChange={v => set('content', v === 'snippet' ? undefined : v)}
              />
              {model}
            </Options>
          </>
        );
      case 'extract':
        return (
          <>
            {pick(
              label('documents', 'Documents to read'),
              step.documents,
              v => set('documents', v),
              {
                required: true,
                only: isDocumentsChoice
              }
            )}
            {textWithValues('instructions', 'What to take out of each document', {
              labelKey: 'extractInstructions'
            })}
            <SchemaFields
              label={label('schema', 'Fields of each document')}
              hint={hint('schema', 'What each document gives, such as a summary and a date.')}
              value={step.schema}
              onChange={v => set('schema', v)}
              required
            />
            <Options>
              {text('system', 'Role of the model', { rows: 3 })}
              <SelectField
                label={label('quotes', 'Field with quotes to check')}
                hint={hint(
                  'quotes',
                  'Each quote in this field is looked up in the document, word for word. Those not found are counted.'
                )}
                value={step.quotes}
                options={[
                  ['', t('workflows.stepEditor.noQuotes', 'Check no quotes')],
                  ...[
                    ...new Set([
                      ...(step.quotes ? [step.quotes] : []),
                      ...quotePathsOf(step.schema)
                    ])
                  ].map(path => [path, path.replaceAll('[]', '').replaceAll('.', ' → ')])
                ]}
                onChange={v => set('quotes', v)}
              />
              {number('maxChars', 'Read at most this many characters', 1, 10000000)}
              {number('limit', 'At most this many documents', 1, 1000, 'limitDocuments')}
              {onItemError}
              {number('retries', 'Tries again', 0, 3)}
              {model}
            </Options>
          </>
        );
      case 'for-each':
        return (
          <>
            {pick(label('items', 'Go through'), step.items, v => set('items', v), {
              required: true,
              only: isListChoice,
              hint: hint('items', 'The steps inside run once for each entry of this list.')
            })}
            <Options>
              {number('parallel', 'At the same time', 1, 8)}
              {number('limit', 'At most this many entries', 1, 1000, 'limitEntries')}
              {onItemError}
              {number('retries', 'Tries again', 0, 3)}
            </Options>
          </>
        );
      case 'check':
        return (
          <>
            {pick(label('target', 'What to check'), step.target, v => set('target', v), {
              required: true
            })}
            <ListField
              label={label('criteria', 'Criteria')}
              items={(step.criteria || []).map(entry =>
                typeof entry === 'string' ? entry : entry.text
              )}
              onChange={v =>
                set(
                  'criteria',
                  // A criterion with an id keeps it while its row stays in place.
                  v.map((text, index) => {
                    const before = (step.criteria || [])[index];
                    return before && typeof before === 'object' ? { ...before, text } : text;
                  })
                )
              }
              newItem={() => ''}
              addLabel={t('workflows.stepEditor.addCriterion', 'Add a criterion')}
              renderRow={(entry, change, index) => (
                <TextField
                  label={t('workflows.stepEditor.fields.criterion', 'Criterion {{number}}', {
                    number: index + 1
                  })}
                  value={entry}
                  onChange={change}
                />
              )}
            />
            <Options>
              {number('rounds', 'Revisions after a failed check', 0, 2)}
              {text('instructions', 'How to check', { rows: 3, labelKey: 'checkInstructions' })}
              {model}
            </Options>
          </>
        );
      case 'ask-person':
        return (
          <>
            <StepTextWithValues
              step={step}
              field="question"
              label={label('question', 'Question')}
              onChange={onChange}
              choices={choices}
              stepsById={stepsById}
              rows={3}
              template
            />
            {step.answer === 'review' && (
              <StepTextWithValues
                step={step}
                field="draft"
                label={label('draft', 'Text to approve')}
                hint={t(
                  'workflows.stepEditor.draftHint',
                  'The person can change it before they approve. Later steps use the approved text.'
                )}
                onChange={onChange}
                choices={choices}
                stepsById={stepsById}
                rows={3}
                template
              />
            )}
            <VariablesField
              step={step}
              onChange={onChange}
              pick={pick}
              textField={['question', 'draft']}
            />
            {!simple && Array.isArray(approverGroups) && (
              <ApproversField
                value={step.approvers}
                onChange={v => set('approvers', v)}
                groups={approverGroups}
              />
            )}
            <SelectField
              label={label('answer', 'Answer')}
              value={step.answer || 'text'}
              options={[
                ['text', t('workflows.steps.values.answerText', 'Free text')],
                ['confirm', t('workflows.steps.values.answerConfirm', 'Yes or no')],
                ['choice', t('workflows.steps.values.answerChoice', 'A choice')],
                ['review', t('workflows.steps.values.answerReview', 'A text to approve')]
              ]}
              onChange={v => {
                const changed = setField(step, 'answer', v === 'text' ? undefined : v);
                const next =
                  v === 'review'
                    ? { ...changed, draft: step.draft || '' }
                    : setField(changed, 'draft', undefined);
                onChange(
                  v === 'choice'
                    ? { ...next, options: step.options || [{ value: 'yes', label: 'Yes' }] }
                    : setField(next, 'options', undefined)
                );
              }}
            />
            {step.answer === 'choice' && (
              <ListField
                label={label('choices', 'Choices')}
                items={step.options || []}
                onChange={v => set('options', v)}
                newItem={() => ({ value: `choice${(step.options || []).length + 1}`, label: '' })}
                addLabel={t('workflows.stepEditor.addChoice', 'Add a choice')}
                renderRow={(entry, change, index) => (
                  <>
                    <TextField
                      label={t('workflows.stepEditor.fields.choice', 'Choice {{number}}', {
                        number: index + 1
                      })}
                      value={localText(entry.label, language)}
                      onChange={v =>
                        change({
                          ...entry,
                          label: withLocalText(entry.label, v, language) ?? ''
                        })
                      }
                    />
                    {/* A choice that cannot be undone is confirmed before it is sent. */}
                    <CheckboxField
                      label={t(
                        'workflows.stepEditor.fields.choiceConfirm',
                        'Ask the person to confirm this choice'
                      )}
                      value={entry.confirm}
                      onChange={v => {
                        const { confirm: _confirm, ...rest } = entry;
                        change(v ? { ...rest, confirm: true } : rest);
                      }}
                    />
                  </>
                )}
              />
            )}
          </>
        );
      case 'branch':
        return (
          <>
            <StepCondition
              value={step.when}
              onChange={v => set('when', v)}
              pick={pick}
              schemaOf={reference => schemaOfReference(workflow, reference, step)}
            />
            <ArmField
              label={label('ifTrue', 'If it holds, run')}
              step={step}
              field="ifTrue"
              workflow={workflow}
              onChange={onChange}
            />
            <ArmField
              label={label('ifFalse', 'Otherwise run')}
              step={step}
              field="ifFalse"
              workflow={workflow}
              onChange={onChange}
            />
          </>
        );
      case 'action':
        return (
          <>
            <ActionField
              label={label('action', 'Action')}
              value={step.action}
              onChange={v => onChange(withAction(step, v, catalog.tools))}
              tools={catalog.tools}
              personal={catalog.personal}
            />
            {parameters ? (
              <>
                <ActionInputs
                  key={`${step.id} ${normalizeActionId(step.action)}`}
                  parameters={parameters}
                  values={step.with}
                  onChange={v => set('with', v)}
                  pick={pick}
                  hasChoices={choices.length > 0}
                />
                <VariablesField
                  step={step}
                  onChange={onChange}
                  pick={pick}
                  field="with"
                  hidden={Object.keys(parameters.properties || {})}
                  label={t(
                    'workflows.stepEditor.actionInputs.unknown',
                    'Values this action does not know'
                  )}
                />
              </>
            ) : (
              step.action && (
                <VariablesField
                  step={step}
                  onChange={onChange}
                  pick={pick}
                  field="with"
                  hint={hint('with', 'Each value goes to the input of the action with this name.')}
                />
              )
            )}
            <Options>
              <SelectField
                label={label('onError', 'If it fails')}
                value={step.onError || 'fail'}
                options={[
                  ['fail', t('workflows.steps.values.onItemErrorFail', 'Stop the workflow')],
                  ['empty', t('workflows.steps.values.onErrorEmpty', 'Go on without a result')]
                ]}
                onChange={v => set('onError', v === 'fail' ? undefined : v)}
              />
            </Options>
          </>
        );
      case 'write-result':
        return (
          <>
            {text('name', 'File name', { required: true })}
            {textWithValues('template', 'Text of the result', {
              rows: 8,
              mono: true,
              plain: true,
              template: true,
              hint: hint(
                'template',
                'Write the text, and insert the results of earlier steps where they belong.'
              )
            })}
            <Options>
              <SelectField
                label={label('format', 'Format')}
                value={step.format || 'markdown'}
                options={[
                  ['markdown', 'Markdown'],
                  ['text', t('workflows.stepEditor.formats.text', 'Plain text')],
                  ['json', 'JSON']
                ]}
                onChange={v => set('format', v)}
              />
            </Options>
          </>
        );
      default:
        return null;
    }
  };

  return (
    <div className="space-y-3">
      <TextField
        label={label('title', 'Title')}
        hint={hint('title', 'Empty: the name of the kind.')}
        value={localText(step.title, language)}
        onChange={v => set('title', withLocalText(step.title, v, language))}
      />
      {fields()}
    </div>
  );
}

export default StepForm;
