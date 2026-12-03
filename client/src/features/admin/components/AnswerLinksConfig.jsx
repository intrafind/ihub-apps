// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { makeAdminApiCall } from '../../../api/adminApi';
import AdminLoadGate from './AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { useDirtyReport } from '../hooks/useDirtyReport';
import { useSaveSection } from './SaveSections';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import {
  UNVERIFIED_LINK_MODES,
  unverifiedLinkMode
} from '../../../../../shared/sources/answerLinks.js';

/**
 * The option texts of the three modes, in the order they are offered.
 *
 * @param {Function} t
 * @returns {Array<{value: string, label: string, help: string}>}
 */
function modeOptions(t) {
  return [
    {
      value: 'confirm',
      label: t('admin.answerLinks.mode.confirm', 'Ask before opening (recommended)'),
      help: t(
        'admin.answerLinks.mode.confirmHelp',
        'The link is marked. A click shows the website and the full address, and the user decides whether to open it.'
      )
    },
    {
      value: 'text',
      label: t('admin.answerLinks.mode.text', 'Show as text'),
      help: t(
        'admin.answerLinks.mode.textHelp',
        'The link is shown as its text and its address. Users copy the address to open it.'
      )
    },
    {
      value: 'allow',
      label: t('admin.answerLinks.mode.allow', 'Open without asking (not recommended)'),
      help: t(
        'admin.answerLinks.mode.allowHelp',
        'Every link opens with one click, as before. A link a web page asked for looks like any other link.'
      )
    }
  ].filter(option => UNVERIFIED_LINK_MODES.includes(option.value));
}

/**
 * Admin → Security → Links in answers (`platform.json` → `answers.unverifiedLinks`):
 * what the chat does with a link in an answer that does not lead to a source of
 * the chat. A web page the model reads can ask for such a link
 * (`concepts/planted-links/`). Exports and mails always show these links as text.
 *
 * @param {Object} props
 * @param {(dirty: boolean) => void} [props.onDirtyChange] - Reports unsaved edits to the page.
 */
function AnswerLinksConfig({ onDirtyChange }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const groupName = useId();
  const [mode, setMode] = useState('confirm');
  // The mode as last loaded or saved; null until it loaded.
  const [savedMode, setSavedMode] = useState(null);
  const dirty = useDirtyReport(savedMode, mode, onDirtyChange);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const load = useAdminConfigLoad({
    sources: {
      platform: {
        load: async () =>
          (await makeAdminApiCall('/admin/configs/platform', { method: 'GET' })).data,
        onLoad: data => {
          const loaded = unverifiedLinkMode(data?.answers?.unverifiedLinks);
          setMode(loaded);
          setSavedMode(loaded);
        }
      }
    }
  });
  const ready = load.status === 'ready';

  /** Saves the mode. Resolves `false` when nothing was saved, so the page's bar stops. */
  const save = async () => {
    if (!ready) return;
    setSaving(true);
    setMessage(null);
    try {
      // A scoped change of this block only, as the other cards on this page do.
      await makeAdminApiCall('/admin/configs/platform', {
        method: 'PATCH',
        body: { answers: { unverifiedLinks: mode } }
      });
      setSavedMode(mode);
      const text = t('admin.answerLinks.saved', 'Link settings saved.');
      setMessage({ type: 'success', text });
      // Heard through the page's one live region; the message below is only seen.
      announce(text);
      return true;
    } catch (error) {
      const text =
        error.message || t('admin.answerLinks.saveError', 'The link settings could not be saved.');
      setMessage({ type: 'error', text });
      announce(text);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (savedMode) setMode(savedMode);
    setMessage(null);
  };

  useSaveSection('answer-links', {
    dirty,
    saving,
    error: message?.type === 'error' ? message.text : null,
    save,
    discard
  });

  if (!ready) {
    return (
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6">
        <AdminLoadGate
          load={load}
          resourceLabel={t('admin.answerLinks.resource', 'link settings')}
          loadingFallback={
            <div className="flex items-center justify-center py-8">
              <Icon
                name="loader"
                className="h-6 w-6 animate-spin text-admin-accent dark:text-admin-accent-fg-dark"
              />
            </div>
          }
        />
      </div>
    );
  }

  const legendId = `${groupName}-legend`;

  return (
    <div
      className="space-y-6 bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6"
      data-testid="answer-links-config"
    >
      <div>
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {t('admin.answerLinks.title', 'Links in answers')}
        </h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
          {t(
            'admin.answerLinks.description',
            'A web page or document the assistant reads can ask it to add a link to an answer. Such a link can lead to a fake website or send data from the chat. Links to a source of the chat and to pages of $t(product.nameShort) always open. Choose what happens with every other link. Exported chats and emails always show these links as text.'
          )}
        </p>
      </div>

      {message && (
        <div
          data-testid="answer-links-message"
          className={`rounded-md p-3 text-sm ${
            message.type === 'success'
              ? 'bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-300'
              : 'bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-300'
          }`}
        >
          {message.text}
        </div>
      )}

      <fieldset aria-labelledby={legendId}>
        <legend id={legendId} className="text-sm font-medium text-gray-900 dark:text-white">
          {t('admin.answerLinks.legend', 'Links that do not lead to a source')}
        </legend>
        <div className="mt-3 space-y-3">
          {modeOptions(t).map(option => {
            const id = `${groupName}-${option.value}`;
            return (
              <div key={option.value} className="flex items-start gap-3">
                <input
                  id={id}
                  type="radio"
                  name={groupName}
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => setMode(option.value)}
                  aria-describedby={`${id}-help`}
                  className="mt-1 h-4 w-4 text-indigo-600 focus:ring-indigo-500"
                />
                <div>
                  <label
                    htmlFor={id}
                    className="text-sm font-medium text-gray-800 dark:text-gray-200"
                  >
                    {option.label}
                  </label>
                  <p id={`${id}-help`} className="text-sm text-gray-600 dark:text-gray-400">
                    {option.help}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}

export default AnswerLinksConfig;
