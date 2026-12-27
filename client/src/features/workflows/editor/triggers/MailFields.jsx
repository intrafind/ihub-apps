// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { fetchMailSources } from '../../../../api/endpoints/workflowTriggers';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { FIELD_INPUT_CLASS, FIELD_LABEL_CLASS } from '../steps/stepFields';

/** The mailbox value that stands for the own mailbox of the person a trigger runs as. */
const OWN_MAILBOX = 'me';

const PROBLEM_TEXTS = Object.freeze({
  not_connected:
    'iHub cannot look into the mailbox: the person it runs as has to connect Outlook Mail again.',
  no_access: 'iHub cannot look into the mailbox: the person it runs as has no access to it.',
  unavailable: 'The mailbox could not be reached last time. iHub tries again.'
});

/**
 * The mailboxes the signed-in person can choose, or null until loaded.
 *
 * @returns {Object[]|null} `{ id, name, mailboxes, connected }`; empty when they cannot be read
 */
export function useMailSources() {
  const [sources, setSources] = useState(null);
  useEffect(() => {
    let active = true;
    Promise.resolve(fetchMailSources())
      .then(response => active && setSources(response?.items ?? []))
      .catch(() => active && setSources([]));
    return () => {
      active = false;
    };
  }, []);
  return sources;
}

/** Which mailbox a mail trigger looks into, and why it cannot. */
function MailFields({ trigger, state, sources, onChange, readOnly }) {
  const { t, i18n } = useTranslation();
  const baseId = useId();
  const list = sources || [];
  const mailbox = trigger.mailbox || OWN_MAILBOX;
  const options = list.flatMap(source =>
    source.mailboxes.map(address => ({ source, integration: source.id, mailbox: address }))
  );
  let selected = options.findIndex(
    option => option.integration === trigger.integration && option.mailbox === mailbox
  );
  if (selected < 0) {
    // Chosen by someone else, or no longer offered: shown, so a save does not change it unseen.
    options.push({ integration: trigger.integration, mailbox });
    selected = options.length - 1;
  }
  const ownerName = state?.owner?.name || state?.owner?.id;
  const labelOf = option => {
    const own =
      ownerName && option.integration === trigger.integration
        ? t('workflows.triggers.ownMailboxOf', 'Own mailbox of {{name}}', { name: ownerName })
        : t('workflows.triggers.ownMailbox', 'Your own mailbox');
    const name = option.mailbox === OWN_MAILBOX ? own : option.mailbox;
    return list.length > 1 && option.source
      ? `${name} (${getLocalizedContent(option.source.name, i18n.language)})`
      : name;
  };
  const source = options[selected].source;
  const problem = state?.mailProblem || null;
  return (
    <div className="space-y-2">
      <div>
        <label htmlFor={`${baseId}-mailbox`} className={FIELD_LABEL_CLASS}>
          {t('workflows.triggers.mailbox', 'Mailbox')}
        </label>
        <select
          id={`${baseId}-mailbox`}
          value={selected}
          disabled={readOnly || sources === null}
          onChange={event => {
            const next = options[Number(event.target.value)];
            onChange({ ...trigger, integration: next.integration, mailbox: next.mailbox });
          }}
          className={FIELD_INPUT_CLASS}
        >
          {options.map((option, index) => (
            <option key={`${option.integration}/${option.mailbox}`} value={index}>
              {labelOf(option)}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs text-fg-muted">
        {t(
          'workflows.triggers.mailHint',
          'iHub looks for new mail every few minutes and starts one run per mail. Mail that is already in the inbox starts nothing. The Start step has the subject, the sender and the text of the mail, for the steps to use.'
        )}
      </p>
      {problem && (
        <p
          className="rounded-control bg-warning-subtle px-2 py-1 text-xs text-warning"
          data-testid={`mail-problem-${trigger.id}`}
        >
          {t(`workflows.triggers.mailProblem.${problem}`, PROBLEM_TEXTS[problem] || '')}
        </p>
      )}
      {!state?.owner && source && !source.connected && (
        <p
          className="rounded-control bg-warning-subtle px-2 py-1 text-xs text-warning"
          data-testid={`mail-connect-${trigger.id}`}
        >
          {t(
            'workflows.triggers.mailConnect',
            'You have not connected Outlook Mail yet. Nothing starts until you do.'
          )}{' '}
          <Link to="/settings/integrations" className="underline">
            {t('workflows.triggers.mailConnectLink', 'Connect Outlook Mail')}
          </Link>
        </p>
      )}
    </div>
  );
}

export default MailFields;
