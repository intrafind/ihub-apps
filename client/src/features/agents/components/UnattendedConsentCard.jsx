// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { giveUnattendedConsent, withdrawUnattendedConsent } from '../../../api';
import { errorMessage } from '../../tasks/utils/taskFormat';

/**
 * The consent to run without approval: off by default. When nobody is
 * present and a run of the agent has read content from outside, a call that
 * sends data out or deletes something waits for a person. Giving the consent
 * (typed confirmation) lets such calls run; it no longer counts once a tool
 * or connected system of the agent changes.
 *
 * @param {Object} props
 * @param {string} props.agentId
 * @param {{givenBy: {name: string|null, id: string}, givenAt: string, current: boolean}|null} props.consent
 * @param {(consent: Object|null) => void} [props.onChange]
 * @param {string|null} [props.updatedAt] - when the agent shown was last changed: the
 *   consent is refused when it changed since
 * @param {boolean} [props.scopeUnsaved] - a change to what the consent covers is not saved
 *   yet: the consent would cover the stored agent, so it is given only after saving
 */
export default function UnattendedConsentCard({
  agentId,
  consent,
  onChange,
  scopeUnsaved = false,
  updatedAt = null
}) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const announce = useAnnounce();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const active = Boolean(consent?.current);
  const token = t('agents.consent.token');

  const give = async () => {
    setBusy(true);
    setError(null);
    try {
      const given = await giveUnattendedConsent(agentId, updatedAt ? { updatedAt } : {});
      setConfirming(false);
      onChange?.(given);
      announce(t('agents.consent.onText'));
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await withdrawUnattendedConsent(agentId);
      onChange?.(null);
      announce(t('agents.consent.offText'));
    } catch (err) {
      const message = errorMessage(err, t);
      setError(message);
      announce(message);
    } finally {
      setBusy(false);
    }
  };

  const givenAt = consent?.givenAt
    ? new Date(consent.givenAt).toLocaleDateString(i18n.language, { dateStyle: 'medium' })
    : '';

  return (
    <section
      aria-labelledby={titleId}
      className="mt-4 rounded-xl border border-line bg-surface p-4"
      data-testid="agent-unattended-consent"
    >
      <h2 id={titleId} className="text-sm font-semibold text-fg">
        {t('agents.consent.title')}
      </h2>
      <p className="mt-1 text-sm text-fg-secondary">
        {active ? t('agents.consent.onText') : t('agents.consent.offText')}
      </p>
      {consent && (
        <p className="mt-2 flex items-center gap-1 text-xs text-fg-tertiary">
          <Icon name={active ? 'shield-check' : 'exclamation-triangle'} size="xs" />
          {active
            ? t('agents.consent.givenBy', {
                name: consent.givenBy?.name || consent.givenBy?.id,
                date: givenAt
              })
            : t('agents.consent.outdated', {
                name: consent.givenBy?.name || consent.givenBy?.id,
                date: givenAt
              })}
        </p>
      )}
      {error && !confirming && <p className="mt-2 text-sm text-danger">{error}</p>}
      {!active && scopeUnsaved && (
        <p className="mt-2 text-xs text-fg-tertiary">{t('agents.consent.saveFirst')}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {!active && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
            disabled={busy || scopeUnsaved}
            className="rounded-lg border border-line-control px-3 py-1.5 text-sm text-fg hover:bg-surface-muted focus:outline-hidden focus:ring-2 focus:ring-focus disabled:opacity-60"
          >
            {t('agents.consent.give')}
          </button>
        )}
        {/* An outdated consent is withdrawn too: restoring its scope would make it count again. */}
        {consent && (
          <button
            type="button"
            onClick={withdraw}
            disabled={busy}
            className="rounded-lg border border-line-control px-3 py-1.5 text-sm text-fg hover:bg-surface-muted focus:outline-hidden focus:ring-2 focus:ring-focus disabled:opacity-60"
          >
            {t('agents.consent.withdraw')}
          </button>
        )}
      </div>
      <ConfirmDialog
        isOpen={confirming}
        title={t('agents.consent.dialogTitle')}
        message={t('agents.consent.dialogMessage')}
        consequences={[
          t('agents.consent.consequenceSend'),
          t('agents.consent.consequenceScope'),
          t('agents.consent.consequenceApprovals')
        ]}
        typedConfirmation={{ token }}
        confirmLabel={t('agents.consent.confirm')}
        danger
        busy={busy}
        error={error}
        onConfirm={give}
        onDeny={() => setConfirming(false)}
      />
    </section>
  );
}
