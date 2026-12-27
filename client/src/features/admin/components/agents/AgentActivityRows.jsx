// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchAgentActivity } from '../../../../api';
import { errorMessage } from '../../../tasks/utils/taskFormat';
import { failureCategoryLabel } from '../runs/adminRunFormat';
import useUsageQuery from '../usage/useUsageQuery';
import { formatCompact, formatNumber, formatPercent } from '../usage/usageFormat';
import { changeText, limitText, reportedDone, setAside } from './agentActivityFormat';

const LAST_30_DAYS = { range: '30d' };

/**
 * What one provided or shared agent did in the last 30 days, as lines of a card.
 *
 * @param {{agentId: string, Row: Function}} props - `Row`: a line of the card (`label`, `children`)
 */
export default function AgentActivityRows({ agentId, Row }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const load = useCallback(
    params => fetchAgentActivity({ ...params, agent: agentId, lang }),
    [agentId, lang]
  );
  const { data, error } = useUsageQuery(load, LAST_30_DAYS);
  if (error) {
    return (
      <Row label={t('admin.agents.activity.runs')}>
        {errorMessage(error, t('admin.agents.activity.loadError'))}
      </Row>
    );
  }
  if (!data) return <Row label={t('admin.agents.activity.runs')}>{t('admin.agents.loading')}</Row>;
  const { ends, total } = data.runs;
  const [row] = data.agents;
  const count = (key, value) =>
    value > 0 && `${formatNumber(value, lang)} ${t(`admin.agents.activity.counted.${key}`)}`;
  const parts = [
    count('done', reportedDone(ends)),
    count('person', ends.person),
    count('failed', ends.failed),
    count('aside', setAside(ends))
  ].filter(Boolean);
  const change = changeText(t, row.tokens, row.previousTokens, lang);
  return (
    <>
      <Row label={t('admin.agents.activity.runs')}>
        {total === 0
          ? t('admin.agents.activity.noRuns')
          : `${formatNumber(total, lang)}: ${parts.join(', ')}`}
      </Row>
      {data.causes.length > 0 && (
        <Row label={t('admin.agents.activity.causes')}>
          {data.causes
            .map(({ category, count: runs }) => `${failureCategoryLabel(t, category)} (${runs})`)
            .join(' · ')}
        </Row>
      )}
      <Row label={t('admin.agents.activity.columns.tokens')}>
        {[
          formatCompact(row.tokens, lang),
          change && t('admin.agents.activity.changeBefore', { change }),
          row.tokensPerRun !== null &&
            t('admin.agents.activity.perRunValue', {
              tokens: formatCompact(row.tokensPerRun, lang)
            })
        ]
          .filter(Boolean)
          .join(' · ')}
      </Row>
      {row.models.length > 0 && (
        <Row label={t('admin.agents.activity.modelsUsed')}>
          {row.models.map(model => model.name).join(', ')}
        </Row>
      )}
      <Row label={t('admin.agents.activity.backup')}>
        {row.calls === 0
          ? '–'
          : t('admin.agents.activity.backupShare', {
              percent: formatPercent(row.backupShare, lang)
            })}
      </Row>
      {row.limit && (
        <Row label={t('admin.agents.activity.columns.limit')}>{limitText(t, row.limit, lang)}</Row>
      )}
    </>
  );
}
