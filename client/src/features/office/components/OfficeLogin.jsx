// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SparklesIcon,
  EnvelopeIcon,
  ChatBubbleLeftRightIcon,
  ShieldCheckIcon
} from '@heroicons/react/24/outline';
import { useOfficeConfig } from '../contexts/OfficeConfigContext';
import { useEmbeddedHost } from '../contexts/EmbeddedHostContext';
import {
  createPkceParams,
  getStoredPkceVerifier,
  parseAuthCodeFromUrl,
  exchangeAuthCodeForToken,
  getAuthorizeUrl
} from '../api/officeAuth';
import { buildAssetUrl } from '../../../utils/runtimeBasePath';

// Default bullet copy — used when the host adapter does not override it.
// The Outlook taskpane wording; the texts name the product with `$t(product.nameShort)`.
const DEFAULT_OUTLOOK_BULLETS = [
  {
    icon: SparklesIcon,
    key: 'office.login.bullets.apps',
    text: 'Use $t(product.nameShort) AI apps—chat, translation, email tools, and more—directly inside Outlook.'
  },
  {
    icon: EnvelopeIcon,
    key: 'office.login.bullets.mailbox',
    text: 'Work with your mailbox context when an app needs the current email or attachments.'
  },
  {
    icon: ChatBubbleLeftRightIcon,
    key: 'office.login.bullets.chooseApp',
    text: 'Choose an app after you connect, then chat and iterate in the task pane.'
  },
  {
    icon: ShieldCheckIcon,
    key: 'office.login.bullets.signIn',
    text: 'Sign in with your $t(product.nameShort) account securely via the authentication popup.'
  }
];

const OfficeLogin = ({ onSuccess, initialError = null }) => {
  const config = useOfficeConfig();
  const host = useEmbeddedHost();
  const { t } = useTranslation();
  const [isLoading, setIsLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState(() =>
    t('office.login.loading.authenticating', 'Authenticating…')
  );
  const [sessionBanner, setSessionBanner] = useState(initialError);
  const [apiError, setApiError] = useState(null);

  useEffect(() => {
    // eslint-disable-next-line @eslint-react/set-state-in-effect
    setSessionBanner(initialError);
  }, [initialError]);

  const handleAuthenticateClick = async () => {
    setApiError(null);
    setLoadingMessage(t('office.login.loading.popup', 'Complete authentication in the popup…'));
    setIsLoading(true);

    try {
      const { codeVerifier, codeChallenge, state } = await createPkceParams();
      const authorizeUrl = getAuthorizeUrl(config, { codeChallenge, state });

      host.runAuthDialog(
        authorizeUrl,
        async redirectUrl => {
          setLoadingMessage(t('office.login.loading.token', 'Getting your token…'));
          const { code, state: returnedState } = parseAuthCodeFromUrl(redirectUrl);
          if (!code) {
            setApiError('Authorization failed: no code returned.');
            setIsLoading(false);
            return;
          }
          if (!returnedState || returnedState !== state) {
            setApiError('Authentication failed: state mismatch. Please try again.');
            setIsLoading(false);
            return;
          }

          try {
            const codeVerifierToUse = codeVerifier || getStoredPkceVerifier();
            if (!codeVerifierToUse) {
              setApiError('Authentication session expired. Please try again.');
              setIsLoading(false);
              return;
            }
            const tokenData = await exchangeAuthCodeForToken(config, {
              code,
              codeVerifier: codeVerifierToUse
            });

            setLoadingMessage(t('office.login.loading.apps', 'Loading your apps…'));
            if (onSuccess) {
              onSuccess(tokenData);
            }
          } catch (err) {
            const message =
              err && typeof err === 'object' && typeof err.error === 'string'
                ? err.error
                : err && typeof err.message === 'string'
                  ? err.message
                  : 'Token request failed. Please try again.';
            setApiError(message);
            setIsLoading(false);
          }
        },
        error => {
          const message =
            error && typeof error === 'object' && typeof error.message === 'string'
              ? error.message
              : 'Unable to open the authentication dialog. Please try again.';
          setApiError(message);
          setIsLoading(false);
        }
      );
    } catch (err) {
      const message =
        err && typeof err.message === 'string'
          ? err.message
          : 'Authentication failed. Please try again.';
      setApiError(message);
      setIsLoading(false);
    }
  };

  return (
    <div className="w-full h-full flex items-center justify-center bg-slate-50 dark:bg-slate-900">
      <div className="relative w-full max-w-sm px-4">
        <div className="w-full shadow-lg rounded-xl overflow-hidden bg-white dark:bg-slate-800">
          <div className="flex flex-col items-center px-6 pt-6 pb-4 border-b border-slate-200 dark:border-slate-700">
            <div className="w-12 h-12 rounded-lg bg-slate-900 flex items-center justify-center mb-3 dark:bg-slate-700">
              <img
                src={buildAssetUrl('icons/apps-svg-logo.svg')}
                alt={t('product.name', 'iHub Apps')}
                className="w-8 h-8"
              />
            </div>
            <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {t('office.login.welcome', 'Welcome')}
            </h1>
            <p className="text-sm text-slate-500 mt-1 dark:text-slate-400">
              {host.loginSubtitle ||
                (host.kind === 'office'
                  ? t('office.login.subtitle', '$t(product.name) for Outlook')
                  : null)}
            </p>
          </div>

          <div className="px-6 pt-4 pb-6 flex flex-col gap-4">
            {(sessionBanner || apiError) && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-100 rounded-sm px-3 py-2 space-y-1 dark:text-red-300 dark:bg-red-950/50 dark:border-red-900">
                {sessionBanner && <p className="m-0">{sessionBanner}</p>}
                {apiError && (
                  <p
                    className={`m-0 ${sessionBanner ? 'pt-1 border-t border-red-100 dark:border-red-900' : ''}`}
                  >
                    {apiError}
                  </p>
                )}
              </div>
            )}

            <ul className="flex flex-col gap-3 text-left list-none m-0 p-0">
              {(host.loginBullets || DEFAULT_OUTLOOK_BULLETS).map((b, i) => {
                const Icon = b.icon || SparklesIcon;
                return (
                  <li key={i} className="flex gap-3 items-start">
                    <Icon
                      className="h-5 w-5 shrink-0 text-slate-600 mt-0.5 dark:text-slate-400"
                      aria-hidden
                    />
                    <span className="text-sm text-slate-700 leading-snug dark:text-slate-300">
                      {b.key ? t(b.key, b.text) : b.text}
                    </span>
                  </li>
                );
              })}
            </ul>

            <button
              type="button"
              disabled={isLoading}
              onClick={handleAuthenticateClick}
              className="w-full mt-1 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60 disabled:cursor-not-allowed dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
            >
              {isLoading ? loadingMessage : t('office.login.authenticate', 'Authenticate')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default OfficeLogin;
