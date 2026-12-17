// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../utils/localizeContent';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  DISCLAIMER_CLOSED_EVENT,
  DISCLAIMER_OPENED_EVENT,
  acknowledgeDisclaimer,
  isDisclaimerAcknowledged,
  rememberPendingAcknowledgement,
  resolveSignedInAcknowledgement,
  versionOf
} from '../../utils/disclaimerAcknowledgement';
import { acknowledgeDisclaimerOnServer, fetchMyDisclaimerAcknowledgement } from '../../api';
import { useOptionalAuth } from '../contexts/authContextValue';

/**
 * The card of the disclaimer popup. Also drawn by Admin → Disclaimer as a preview,
 * where the button does nothing (`preview`).
 */
export function DisclaimerCard({
  disclaimer,
  currentLanguage,
  onAccept,
  acceptRef,
  preview = false
}) {
  const { t } = useTranslation();
  return (
    <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg max-w-2xl w-full p-6 mx-4">
      <h2 id="disclaimer-title" className="text-xl font-bold mb-4 text-gray-900 dark:text-gray-100">
        {getLocalizedContent(disclaimer.title, currentLanguage) ||
          t('disclaimer.title', 'Disclaimer')}
      </h2>

      <div
        id="disclaimer-content"
        className="max-h-96 overflow-y-auto mb-4 text-gray-700 dark:text-gray-300"
      >
        <p>{getLocalizedContent(disclaimer.text, currentLanguage)}</p>

        {disclaimer.version && disclaimer.updated && (
          <p className="mt-4 text-sm text-gray-600 dark:text-gray-400">
            {t('disclaimer.versionInfo', 'Version {{version}}, Last Updated: {{date}}', {
              version: disclaimer.version,
              date: disclaimer.updated
            })}
          </p>
        )}
      </div>

      <div className="flex justify-end">
        <button
          ref={acceptRef}
          type="button"
          onClick={onAccept}
          disabled={preview}
          className="px-4 py-2 bg-indigo-600 text-white rounded-sm hover:bg-indigo-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {t('disclaimer.accept', 'I Understand')}
        </button>
      </div>
    </div>
  );
}

/** The signed-in user's id, or null for an anonymous visitor (and outside an `AuthProvider`). */
function signedInUserId(auth) {
  const id = auth?.isAuthenticated ? auth.user?.id : null;
  return id && id !== 'anonymous' ? id : null;
}

const serverApi = {
  fetchState: fetchMyDisclaimerAcknowledgement,
  acknowledge: acknowledgeDisclaimerOnServer
};

function DisclaimerPopup({ disclaimer, currentLanguage }) {
  const [isVisible, setIsVisible] = useState(false);
  const dialogRef = useRef(null);
  const acceptBtnRef = useRef(null);
  const auth = useOptionalAuth();
  const authLoading = auth?.isLoading === true;
  const userId = signedInUserId(auth);

  useFocusTrap(dialogRef, {
    isActive: isVisible,
    initialFocusRef: acceptBtnRef
  });

  useEffect(() => {
    if (!disclaimer || authLoading) return undefined;
    let cancelled = false;
    const decide = acknowledged => {
      if (cancelled) return;
      setIsVisible(!acknowledged);
      // The AI-use acknowledgement dialog queues behind this popup (#3326).
      window.dispatchEvent(
        new Event(acknowledged ? DISCLAIMER_CLOSED_EVENT : DISCLAIMER_OPENED_EVENT)
      );
    };
    if (userId) {
      // A signed-in user's acceptance is kept with their account.
      resolveSignedInAcknowledgement(disclaimer, { ...serverApi, userId }).then(decide);
    } else {
      decide(isDisclaimerAcknowledged(disclaimer));
    }
    return () => {
      cancelled = true;
    };
  }, [disclaimer, authLoading, userId]);

  const handleAccept = () => {
    acknowledgeDisclaimer(disclaimer);
    setIsVisible(false);
    if (userId) {
      acknowledgeDisclaimerOnServer({
        version: versionOf(disclaimer),
        ...(currentLanguage ? { language: String(currentLanguage).split('-')[0] } : {})
      }).catch(() => {
        // Sent again on this user's next page load here; another device asks again.
        rememberPendingAcknowledgement(userId, disclaimer);
      });
    }
    window.dispatchEvent(new Event(DISCLAIMER_CLOSED_EVENT));
  };

  if (!isVisible) return null;

  return (
    <div
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="disclaimer-title"
      aria-describedby="disclaimer-content"
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
    >
      <DisclaimerCard
        disclaimer={disclaimer}
        currentLanguage={currentLanguage}
        onAccept={handleAccept}
        acceptRef={acceptBtnRef}
      />
    </div>
  );
}

export default DisclaimerPopup;
