// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { writeClipboardText } from '../../../shared/utils/clipboard';
import { canConfirmExternalOpen, openExternalUrlSettled } from '../../../utils/externalNavigation';
import { addressWarnings, readableAddress } from '../../../../../shared/sources/answerLinks.js';

/**
 * Asks before a link in an answer opens that does not lead to a source of the
 * chat (`utils/answerLinks`). Shows the website in its encoded form and the
 * full address, decoded except for hidden and bidi characters, and never
 * shortened: a long query is itself a warning sign. Cancel has the first focus.
 *
 * **Open link** hands the address to the host (`openExternalUrlSettled`), so it
 * also works in the Outlook task pane and the browser extension. When the host
 * refuses, or cannot confirm that it opened anything, the dialog stays open and
 * says so; the address can still be copied. A link that is not a web address
 * (`mailto:`, `tel:`) can only be copied.
 *
 * @param {Object} props
 * @param {{url: string, host: string, web: boolean}|null} props.link - The link, or null when closed.
 * @param {() => void} props.onClose
 */
function UnverifiedLinkDialog({ link, onClose }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!link) return null;

  const warnings = addressWarnings(link.url);
  const host = warnings.host || link.host;
  const address = readableAddress(link.url);

  const close = () => {
    setError(null);
    setCopied(false);
    setBusy(false);
    onClose();
  };

  const open = async () => {
    setBusy(true);
    setError(null);
    let opened = false;
    try {
      opened = await openExternalUrlSettled(link.url);
    } catch {
      opened = false;
    }
    setBusy(false);
    if (opened && canConfirmExternalOpen()) {
      close();
      return;
    }
    setError(
      opened
        ? t(
            'chatMessage.unverifiedLink.openUnknown',
            'If no browser window opened, copy the address and open it in your browser.'
          )
        : t(
            'chatMessage.unverifiedLink.openFailed',
            'The link could not be opened here. Copy the address and open it in your browser.'
          )
    );
  };

  const copy = async () => {
    try {
      await writeClipboardText(link.url);
      setCopied(true);
      announce(t('chatMessage.unverifiedLink.copied', 'Address copied.'));
    } catch {
      setError(
        t(
          'chatMessage.unverifiedLink.copyFailed',
          'The address could not be copied. Select it and copy it yourself.'
        )
      );
    }
  };

  return (
    <ConfirmDialog
      isOpen
      title={
        host
          ? t('chatMessage.unverifiedLink.title', 'Open link to {{host}}?', { host })
          : t('chatMessage.unverifiedLink.titleNoHost', 'Use this address?')
      }
      message={t(
        'chatMessage.unverifiedLink.message',
        'The assistant wrote this link. It does not lead to a source of this chat. Open it only if you trust this website.'
      )}
      details={
        <div className="space-y-2" data-testid="unverified-link-details">
          {host && (
            <p className="text-sm text-gray-700 dark:text-gray-200">
              {t('chatMessage.unverifiedLink.website', 'Website')}:{' '}
              <strong className="font-semibold" dir="ltr">
                {host}
              </strong>
            </p>
          )}
          {warnings.userInfo && (
            <p className="text-sm text-amber-800 dark:text-amber-300">
              {t(
                'chatMessage.unverifiedLink.userInfo',
                'The text before "@" in this address is not the website. The website is {{host}}.',
                { host }
              )}
            </p>
          )}
          {warnings.punycode && (
            <p className="text-sm text-amber-800 dark:text-amber-300">
              {t(
                'chatMessage.unverifiedLink.punycode',
                'This website name uses non-Latin letters and is shown in its encoded form. It can look like a known website.'
              )}
            </p>
          )}
          <p className="text-sm text-gray-700 dark:text-gray-200">
            {t('chatMessage.unverifiedLink.address', 'Full address')}:
          </p>
          <code
            dir="ltr"
            className="block rounded-sm bg-gray-100 dark:bg-gray-700 px-2 py-1.5 font-mono text-xs text-gray-900 dark:text-gray-100 break-all whitespace-pre-wrap"
            data-testid="unverified-link-address"
          >
            {address}
          </code>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={copy}
              className="rounded-sm px-1 text-sm font-medium text-indigo-700 dark:text-indigo-300 underline hover:no-underline focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
            >
              {t('chatMessage.unverifiedLink.copy', 'Copy address')}
            </button>
            {/* Seen here; heard through the page announcer (`copy`). */}
            <span
              className="text-sm text-gray-600 dark:text-gray-300"
              data-testid="unverified-link-copied"
            >
              {copied ? t('chatMessage.unverifiedLink.copied', 'Address copied.') : ''}
            </span>
          </div>
        </div>
      }
      error={error}
      busy={busy}
      busyLabel={t('chatMessage.unverifiedLink.opening', 'Opening the link…')}
      confirmLabel={t('chatMessage.unverifiedLink.open', 'Open link')}
      hideConfirm={!link.web}
      denyLabel={link.web ? undefined : t('common.close', 'Close')}
      zIndexClassName="z-[70]"
      onConfirm={open}
      onDeny={close}
    />
  );
}

export default UnverifiedLinkDialog;
