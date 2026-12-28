// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Link } from 'react-router-dom';
import Icon from '../../../shared/components/Icon';

/** What a page below Admin → Governance says when it has nothing to show, and the way back. */
export default function GovernanceNotice({ title, text, backTo, backLabel }) {
  return (
    <div className="max-w-md mx-auto px-6 py-16 text-center">
      <Icon name="lock-closed" size="xl" className="text-admin-fg-secondary mx-auto mb-4" />
      <h1 className="text-xl font-semibold text-admin-fg dark:text-admin-fg-dark">{title}</h1>
      {text && (
        <p className="mt-2 text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {text}
        </p>
      )}
      <Link to={backTo} className="inline-block mt-6 text-sm font-medium text-link underline">
        {backLabel}
      </Link>
    </div>
  );
}
