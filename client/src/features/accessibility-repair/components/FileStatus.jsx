// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Badge from '../../../shared/components/Badge';
import Icon from '../../../shared/components/Icon';

const FILE_LOOKS = {
  waiting: { tone: 'neutral', icon: 'clock' },
  running: { tone: 'info', icon: 'refresh' },
  done: { tone: 'success', icon: 'check-circle' },
  needsPerson: { tone: 'warning', icon: 'exclamation-triangle' },
  refused: { tone: 'danger', icon: 'x-circle' },
  failed: { tone: 'danger', icon: 'x-circle' },
  skipped: { tone: 'neutral', icon: 'document' }
};

const CHECK_ICONS = {
  passed: 'check',
  failed: 'exclamation-triangle',
  notChecked: 'minus-circle',
  unavailable: 'minus-circle'
};

/** The state of a file: a sign and a word, not only a colour. */
export function FileStatus({ status }) {
  const { t } = useTranslation();
  const { tone, icon } = FILE_LOOKS[status] || FILE_LOOKS.waiting;
  return (
    <Badge tone={tone} className="whitespace-nowrap" icon={<Icon name={icon} size="xs" />}>
      {t(`accessibilityRepair.fileStatus.${status}`)}
    </Badge>
  );
}

/**
 * What the automatic check said. It is a line of text and no green sign: it
 * proves little alone, and the pages to look at stand next to it.
 */
export function CheckResult({ check }) {
  const { t } = useTranslation();
  if (!check) return null;
  return (
    <span className="inline-flex items-start gap-1 text-sm text-fg-muted">
      <Icon name={CHECK_ICONS[check]} size="xs" className="mt-1 shrink-0" />
      {t(`accessibilityRepair.check.${check}`)}
    </span>
  );
}
