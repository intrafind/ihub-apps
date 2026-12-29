// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Button from '../../../shared/components/Button';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import {
  initialProfileOf,
  useIFinderProfiles
} from '../../ifinder-browser/hooks/useIFinderProfiles';
import { importFromIFinder } from '../api';
import { FIELD_CLASS } from './parts';

/** Adds the first hits of an iFinder search to a case. */
export default function IFinderImport(props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (open) return <ImportForm {...props} />;
  return (
    <Button
      variant="secondary"
      className="mt-3"
      disabled={props.disabled}
      onClick={() => setOpen(true)}
    >
      {t('investigation.ifinder.open', 'Add from iFinder')}
    </Button>
  );
}

function ImportForm({ id, disabled, onImported }) {
  const { t, i18n } = useTranslation();
  const formId = useId();
  const { listing } = useIFinderProfiles({ lang: i18n.language });
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState(null);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState(null);
  const queryRef = useRef(null);
  // The button that opened the form is gone: the focus goes on to its first field.
  useEffect(() => queryRef.current?.focus(), []);
  const profile = chosen || initialProfileOf(listing) || '';

  const submit = async event => {
    event.preventDefault();
    if (!query.trim()) return;
    setImporting(true);
    setMessage(null);
    try {
      const answer = await importFromIFinder(id, {
        query: query.trim(),
        ...(profile ? { searchProfile: profile } : {})
      });
      await onImported(answer);
      setMessage({
        text: t('investigation.ifinder.added', {
          count: answer.items.length,
          defaultValue: '{{count}} documents added.'
        })
      });
    } catch (failure) {
      setMessage({ failed: true, text: apiErrorMessage(failure, t) });
    } finally {
      setImporting(false);
    }
  };

  return (
    <form onSubmit={submit} className="mt-4 rounded-control border border-line bg-surface p-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <label htmlFor={`${formId}-query`} className="mb-1 block text-sm font-medium text-fg">
            {t('investigation.ifinder.query', 'Search in iFinder')}
          </label>
          <input
            id={`${formId}-query`}
            ref={queryRef}
            maxLength={2000}
            value={query}
            onChange={event => setQuery(event.target.value)}
            aria-describedby={`${formId}-hint`}
            className={`min-h-9 w-full ${FIELD_CLASS}`}
          />
        </div>
        {listing?.items.length > 1 && (
          <div className="min-w-0 basis-48">
            <label htmlFor={`${formId}-profile`} className="mb-1 block text-sm font-medium text-fg">
              {t('investigation.ifinder.profile', 'Search profile')}
            </label>
            <select
              id={`${formId}-profile`}
              value={profile}
              onChange={event => setChosen(event.target.value)}
              className={`min-h-9 w-full ${FIELD_CLASS}`}
            >
              {listing.items.map(item => (
                <option key={item.id} value={item.id}>
                  {getLocalizedContent(item.name, i18n.language) || item.id}
                </option>
              ))}
            </select>
          </div>
        )}
        <Button type="submit" loading={importing} disabled={disabled || !query.trim()}>
          {t('investigation.ifinder.add', 'Add the first hits')}
        </Button>
      </div>
      <p id={`${formId}-hint`} className="mt-2 text-sm text-fg-muted">
        {t(
          'investigation.ifinder.hint',
          'Adds up to 25 documents that you may read. Remove what does not belong to the case.'
        )}
      </p>
      {message && (
        <p
          role={message.failed ? 'alert' : 'status'}
          className={`mt-2 text-sm ${message.failed ? 'text-danger' : 'text-fg'}`}
        >
          {message.text}
        </p>
      )}
    </form>
  );
}
