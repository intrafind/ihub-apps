// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Badge from '../../../../shared/components/Badge';
import Icon from '../../../../shared/components/Icon';
import { CHECKBOX_CLASS, SECONDARY_BUTTON_CLASS } from '../formStyles';
import { OUTCOME_TONES, PartLinks, assistantName, partsOf, switchOverHref } from './switchOverUi';

/** Whether an assistant is an app now; its app may have been deleted since. */
export const isImported = assistant => Boolean(assistant.imported?.appExists);

function contentsOf(assistant, t) {
  return [
    ['model', assistant.model && t('admin.switchOver.assistants.model', { name: assistant.model })],
    ['files', assistant.files],
    ['webPages', assistant.webPages],
    ['connections', assistant.integrations],
    ['questions', assistant.pastAnswers]
  ]
    .filter(([, value]) => value)
    .map(([id, value]) =>
      typeof value === 'number' ? t(`admin.switchOver.assistants.${id}`, { count: value }) : value
    )
    .join(' · ');
}

function ImportedLinks({ run, assistant }) {
  const { t } = useTranslation();
  const name = assistantName(assistant, t);
  return (
    <>
      <Link
        to={`/admin/apps/${encodeURIComponent(assistant.imported.appId)}`}
        className={SECONDARY_BUTTON_CLASS}
        aria-label={t('admin.switchOver.assistants.openAppOf', { name })}
      >
        {t('admin.switchOver.assistants.openApp')}
      </Link>
      <Link
        to={switchOverHref(run.id, `/compare?assistant=${encodeURIComponent(assistant.key)}`)}
        className={SECONDARY_BUTTON_CLASS}
        aria-label={t('admin.switchOver.assistants.compareOf', { name })}
      >
        <Icon name="arrows-right-left" size="sm" />
        {t('admin.switchOver.assistants.compare')}
      </Link>
    </>
  );
}

/**
 * The assistants of an export: which to import, how much each would lose, and
 * what became of the imported ones.
 *
 * @param {Object} props
 * @param {Object} props.run - The switch-over
 * @param {Set<string>} props.chosen - Keys of the chosen assistants
 * @param {(chosen: Set<string>) => void} props.onChoose
 * @param {(assistant: Object) => void} props.onOpen - Show one in detail
 * @param {boolean} props.disabled - An import runs: nothing can be chosen
 */
export default function AssistantList({ run, chosen, onChoose, onOpen, disabled }) {
  const { t } = useTranslation();
  const open = run.assistants.filter(assistant => !isImported(assistant));
  const all = open.length > 0 && open.every(({ key }) => chosen.has(key));

  const toggle = key => {
    const next = new Set(chosen);
    if (!next.delete(key)) next.add(key);
    onChoose(next);
  };

  return (
    <div className="rounded-lg border border-line bg-surface">
      {open.length > 1 && (
        <label className="flex items-center gap-3 border-b border-line px-4 py-3 text-sm font-medium text-fg">
          <input
            type="checkbox"
            className={CHECKBOX_CLASS}
            checked={all}
            disabled={disabled}
            onChange={() => onChoose(new Set(all ? [] : open.map(({ key }) => key)))}
          />
          {t('admin.switchOver.assistants.all', { count: open.length })}
        </label>
      )}
      <ul className="divide-y divide-line">
        {run.assistants.map(assistant => {
          const name = assistantName(assistant, t);
          const imported = isImported(assistant);
          return (
            <li
              key={assistant.key}
              className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center"
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                {imported ? (
                  <Icon name="check-circle" className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                ) : (
                  <input
                    type="checkbox"
                    className={`${CHECKBOX_CLASS} mt-0.5`}
                    aria-label={t('admin.switchOver.assistants.choose', { name })}
                    checked={chosen.has(assistant.key)}
                    disabled={disabled}
                    onChange={() => toggle(assistant.key)}
                  />
                )}
                <div className="min-w-0">
                  <p className="font-medium text-fg-strong wrap-anywhere">{name}</p>
                  <p className="text-sm text-fg-muted wrap-anywhere">{contentsOf(assistant, t)}</p>
                  <p className="mt-1 flex flex-wrap gap-1.5">
                    {imported && (
                      <Badge tone="success">{t('admin.switchOver.assistants.imported')}</Badge>
                    )}
                    {['lost', 'manual', 'changed']
                      .filter(outcome => assistant.outcomes[outcome] > 0)
                      .map(outcome => (
                        <Badge key={outcome} tone={OUTCOME_TONES[outcome]}>
                          {t(`admin.switchOver.count.${outcome}`, {
                            count: assistant.outcomes[outcome]
                          })}
                        </Badge>
                      ))}
                  </p>
                  {assistant.imported && !imported && (
                    <div className="mt-1 text-sm text-fg-muted">
                      <p>{t('admin.switchOver.assistants.appDeleted')}</p>
                      {partsOf(assistant.imported.stillThere).length > 0 && (
                        <>
                          <p>{t('admin.switchOver.assistants.stillThere')}</p>
                          <PartLinks parts={partsOf(assistant.imported.stillThere)} />
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2 pl-7 sm:pl-0">
                {imported && <ImportedLinks run={run} assistant={assistant} />}
                <button
                  type="button"
                  className={SECONDARY_BUTTON_CLASS}
                  onClick={() => onOpen(assistant)}
                  aria-label={t('admin.switchOver.assistants.detailsOf', { name })}
                >
                  {t('admin.switchOver.assistants.details')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
