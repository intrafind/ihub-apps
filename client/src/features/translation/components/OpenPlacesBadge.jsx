// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Badge from '../../../shared/components/Badge';
import Icon from '../../../shared/components/Icon';

/** How many places of a translation somebody should still look at. */
function OpenPlacesBadge({ open }) {
  const { t } = useTranslation();
  return open > 0 ? (
    <Badge tone="warning" icon={<Icon name="exclamation-triangle" size="xs" />}>
      {t('documentTranslation.review.left', { count: open })}
    </Badge>
  ) : (
    <Badge tone="success" icon={<Icon name="check-circle" size="xs" />}>
      {t('documentTranslation.review.none')}
    </Badge>
  );
}

export default OpenPlacesBadge;
