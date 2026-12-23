// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import Button from '../../../shared/components/Button';

/** The name of a value the step reads by one of its own fields; other names are the author's. */
function valueNameOf(t, name) {
  switch (name) {
    case 'documents':
      return t('workflows.stepValues.names.documents', 'Documents');
    case 'content':
      return t('workflows.stepValues.names.content', 'Text to read');
    case 'items':
      return t('workflows.stepValues.names.items', 'Items');
    case 'target':
      return t('workflows.stepValues.names.target', 'What it checks');
    case 'profile':
      return t('workflows.stepValues.names.profile', 'Search profile');
    case 'search':
      return t('workflows.stepValues.names.search', 'Search');
    case 'filters':
      return t('workflows.stepValues.names.filters', 'Filters');
    case 'project':
      return t('workflows.stepValues.names.project', 'Project');
    case 'queries':
      return t('workflows.stepValues.names.queries', 'Search queries');
    case 'earlierSteps':
      return t('workflows.stepValues.names.earlierSteps', 'Answers of the earlier steps');
    default:
      return name;
  }
}

/** Where a value comes from, in words. */
function originText(t, { kind, title }) {
  switch (kind) {
    case 'step':
      return t('workflows.stepValues.from.step', 'from “{{title}}”', { title });
    case 'input':
      return t('workflows.stepValues.from.input', 'from the input “{{title}}”', { title });
    case 'item':
      return t('workflows.stepValues.from.item', 'from the item');
    case 'chat':
      return t('workflows.stepValues.from.chat', 'from the chat');
    case 'conversation':
      return t('workflows.stepValues.from.conversation', 'read as the conversation so far');
    case 'person':
      return t('workflows.stepValues.from.person', 'given at the start');
    default:
      return t('workflows.stepValues.from.fixed', 'set in the step');
  }
}

const isEmpty = value =>
  value === null ||
  value === undefined ||
  value === '' ||
  (typeof value === 'object' && Object.keys(value).length === 0);

const isPlain = value => value === null || typeof value !== 'object';

/** Text or data in a box that scrolls; the box takes focus so a keyboard can scroll it. */
function ValueBox({ children, label, mono = false }) {
  return (
    <pre
      // A scrolling region without controls has to be reachable by keyboard (WCAG 2.1.1).
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      role="group"
      aria-label={label}
      className={`max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border border-line-subtle bg-surface-muted px-2.5 py-1.5 text-xs text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus ${
        mono ? 'font-mono' : 'font-sans'
      }`}
    >
      {children}
    </pre>
  );
}

/**
 * One value as a person reads it: a text as text, a list of texts line by
 * line, an object by its fields, and anything deeper as JSON.
 */
function ShownValue({ value, label, nested = false }) {
  const { t } = useTranslation();
  if (isEmpty(value)) {
    return (
      <p className="text-xs italic text-fg-muted">{t('workflows.stepValues.empty', 'Empty')}</p>
    );
  }
  if (typeof value === 'boolean') {
    return (
      <ValueBox label={label}>
        {value ? t('workflows.stepValues.yes', 'Yes') : t('workflows.stepValues.no', 'No')}
      </ValueBox>
    );
  }
  if (isPlain(value)) return <ValueBox label={label}>{String(value)}</ValueBox>;
  if (Array.isArray(value) && value.every(isPlain)) {
    return <ValueBox label={label}>{value.map(entry => String(entry ?? '')).join('\n')}</ValueBox>;
  }
  if (!Array.isArray(value) && !nested) {
    return (
      <dl className="space-y-1.5 border-l-2 border-line pl-2.5">
        {Object.entries(value).map(([key, entry]) => (
          <div key={key}>
            <dt className="font-mono text-xs text-fg-muted">{key}</dt>
            <dd className="mt-0.5">
              <ShownValue value={entry} label={key} nested />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <ValueBox label={label} mono>
      {JSON.stringify(value, null, 2)}
    </ValueBox>
  );
}

/** Says that a long value was cut. */
function ShortenedNote() {
  const { t } = useTranslation();
  return (
    <p className="mt-1 text-xs text-fg-muted">
      {t('workflows.stepValues.shortened', 'Shortened. The run used the full value.')}
    </p>
  );
}

/** Which item of a For each is shown, with the way to the one before and after it. */
function ItemPicker({ loop, onPick }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const pickedRef = useRef(false);
  const name = loop.label
    ? t('workflows.stepValues.itemNamed', 'Item {{number}} of {{total}}: {{label}}', {
        number: loop.item,
        total: loop.total,
        label: loop.label
      })
    : t('workflows.stepValues.item', 'Item {{number}} of {{total}}', {
        number: loop.item,
        total: loop.total
      });
  // The item the person moved to is said once its values are here.
  useEffect(() => {
    if (pickedRef.current) announce(name);
  }, [name, announce]);
  const pick = number => {
    pickedRef.current = true;
    onPick(number);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="min-w-48 flex-1 wrap-anywhere text-xs font-medium text-fg">{name}</p>
      <Button
        variant="ghost"
        size="sm"
        disabled={loop.item <= 1}
        onClick={() => pick(loop.item - 1)}
      >
        {t('workflows.stepValues.previousItem', 'Previous item')}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={loop.item >= loop.total}
        onClick={() => pick(loop.item + 1)}
      >
        {t('workflows.stepValues.nextItem', 'Next item')}
      </Button>
    </div>
  );
}

/** What came out of the step: its result, its error, or that there is none yet. */
function StepOutcome({ values }) {
  const { t } = useTranslation();
  if (values.error) {
    return (
      <p className="wrap-anywhere text-xs text-danger">
        {values.error.message || values.error.code}
      </p>
    );
  }
  if (values.output) {
    return (
      <>
        <ShownValue
          value={values.output.value}
          label={t('workflows.stepValues.output', 'Output')}
        />
        {values.output.shortened && <ShortenedNote />}
      </>
    );
  }
  return (
    <p className="text-xs italic text-fg-muted">
      {t('workflows.stepValues.noOutput', 'No output yet')}
    </p>
  );
}

/**
 * What one step of a workflow run read and returned: every input with its name,
 * where it comes from and its value, and the output or the error. The server
 * works the values out and sends them only to the person the run belongs to
 * (`GET /api/runs/{runId}/plan/steps/{stepId}`).
 *
 * @param {Object} props
 * @param {string} props.runId
 * @param {string} props.stepId
 * @param {string} [props.version] - Changes when the step may have moved on, to read it again.
 */
function StepRunValues({ runId, stepId, version }) {
  const { t, i18n } = useTranslation();
  const language = (i18n.language || 'en').slice(0, 2);
  const [values, setValues] = useState(null);
  const [failed, setFailed] = useState(false);
  // The item of a For each the person picked; null lets the server choose.
  const [item, setItem] = useState(null);

  useEffect(() => {
    let active = true;
    const path = `/runs/${encodeURIComponent(runId)}/plan/steps/${encodeURIComponent(stepId)}`;
    apiClient
      .get(path, { params: { lang: language, ...(item ? { item } : {}) } })
      .then(response => {
        if (!active) return;
        setValues(response.data);
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [runId, stepId, version, language, item]);

  if (!values) {
    return (
      <p className="text-xs text-fg-muted">
        {failed
          ? t('workflows.stepValues.unavailable', 'The values of this step cannot be shown.')
          : t('workflows.stepValues.loading', 'Loading the values…')}
      </p>
    );
  }

  const { loop, inputs = [] } = values;
  if (loop && !loop.itemsKept) {
    return (
      <p className="text-xs text-fg-muted">
        {t(
          'workflows.stepValues.itemsNotKept',
          'The values of single items are kept while the run is running, and after a test. Open the result of “{{title}}” to see what all items returned.',
          { title: loop.title }
        )}
      </p>
    );
  }
  const items = loop && loop.total > 0 && <ItemPicker loop={loop} onPick={setItem} />;
  if (values.status === 'pending' || values.status === 'skipped') {
    return (
      <div className="space-y-3" data-testid={`step-values-${stepId}`}>
        {items}
        <p className="text-xs text-fg-muted">
          {values.status === 'skipped'
            ? t('workflows.stepValues.skipped', 'This step was skipped.')
            : t('workflows.stepValues.notStarted', 'This step has not started.')}
        </p>
      </div>
    );
  }

  const start = values.kind === 'start';
  return (
    <div className="space-y-3" data-testid={`step-values-${stepId}`}>
      {items}
      <section>
        <h4 className="mb-1 text-xs font-semibold text-fg-secondary">
          {t('workflows.stepValues.input', 'Input')}
        </h4>
        {inputs.length === 0 ? (
          <p className="text-xs italic text-fg-muted">
            {t('workflows.stepValues.noInput', 'This step reads no values.')}
          </p>
        ) : (
          <dl className="space-y-2">
            {inputs.map((input, index) => (
              // The server sends them in a fixed order, and a name may occur twice.
              // eslint-disable-next-line @eslint-react/no-array-index-key
              <div key={`${input.name}:${index}`}>
                <dt className="text-xs text-fg">
                  <span className="font-medium">{valueNameOf(t, input.name)}</span>
                  {!start && (
                    <span className="ml-1.5 text-fg-muted">
                      {(input.from || []).map(origin => originText(t, origin)).join(', ')}
                    </span>
                  )}
                </dt>
                <dd className="mt-1">
                  <ShownValue value={input.value} label={valueNameOf(t, input.name)} />
                  {input.shortened && <ShortenedNote />}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      {/* What the Start step returns is what it was given. */}
      {(!start || values.error) && (
        <section>
          <h4 className="mb-1 text-xs font-semibold text-fg-secondary">
            {t('workflows.stepValues.output', 'Output')}
          </h4>
          <StepOutcome values={values} />
        </section>
      )}
      {values.model && (
        <p className="text-xs text-fg-muted">
          {t('workflows.stepValues.model', 'Model: {{model}}', { model: values.model })}
        </p>
      )}
    </div>
  );
}

export default StepRunValues;
