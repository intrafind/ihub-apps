// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { diagramEditorFrameUrl } from '../../../../../shared/diagramFiles.js';

/** How long the editor may take to say it is ready before the dialog says it did not. */
const READY_TIMEOUT_MS = 30000;

/** The origin of the editor's address, or null when it is not a URL. */
function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Edit in draw.io: one `.drawio` file of a chat, open in the draw.io editor.
 *
 * The editor runs in a frame in embed mode with the JSON protocol
 * (`shared/diagramFiles.js`): it says it is ready (`init`), the dialog sends
 * the diagram (`load`), and Save & Exit sends it back (`save`). Only messages
 * from the editor's frame and the editor's origin are read, and the diagram is
 * sent to that origin only. The diagram itself never leaves the browser for
 * the editor's server: draw.io edits it in the page.
 *
 * @param {Object} props
 * @param {boolean} props.isOpen - Whether the dialog is shown. Mount it anew (a `key`) for
 *   another file: its state starts with the opening.
 * @param {string} props.editorUrl - The editor's address (`artifacts.diagramEditor.url`).
 * @param {string} props.title - The file's name, shown in the dialog and the editor.
 * @param {() => Promise<string>} props.loadXml - The diagram to open.
 * @param {(xml: string) => Promise<void>} props.onSave - Keeps the edited diagram.
 * @param {() => void} props.onClose - Closes the dialog.
 * @returns {JSX.Element|null}
 */
export default function DrawioEditorDialog({ isOpen, editorUrl, title, loadXml, onSave, onClose }) {
  const { t, i18n } = useTranslation();
  const frameRef = useRef(null);
  const headingRef = useRef(null);
  const xmlRef = useRef(null);
  const savingRef = useRef(false);
  const [status, setStatus] = useState(() => (originOf(editorUrl) ? 'loading' : 'noEditor'));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const editorOrigin = useMemo(() => originOf(editorUrl), [editorUrl]);
  const frameUrl = useMemo(
    () => (editorOrigin ? diagramEditorFrameUrl(editorUrl, { lang: i18n.language }) : null),
    [editorUrl, editorOrigin, i18n.language]
  );

  // Latest callbacks, so the message listener is set up once per opening.
  const handlersRef = useRef({ onSave, onClose, loadXml });
  handlersRef.current = { onSave, onClose, loadXml };

  useEffect(() => {
    if (!isOpen || !editorOrigin) return undefined;
    let cancelled = false;
    let ready = false;
    xmlRef.current = handlersRef.current.loadXml();
    xmlRef.current.catch(() => {
      if (!cancelled) setStatus('loadFailed');
    });

    const post = message =>
      frameRef.current?.contentWindow?.postMessage(JSON.stringify(message), editorOrigin);

    const onMessage = async event => {
      if (event.origin !== editorOrigin) return;
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      if (typeof event.data !== 'string') return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message?.event === 'init') {
        ready = true;
        try {
          const xml = await xmlRef.current;
          if (cancelled) return;
          post({ action: 'load', xml, title, autosave: 0 });
          setStatus('ready');
        } catch {
          if (!cancelled) setStatus('loadFailed');
        }
      } else if (message?.event === 'save' && typeof message.xml === 'string') {
        // One save at a time: a second Save & Exit while the first is on its
        // way would make a second version.
        if (savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setError('');
        try {
          await handlersRef.current.onSave(message.xml);
          if (!cancelled) handlersRef.current.onClose();
        } catch (saveError) {
          if (cancelled) return;
          const detail =
            saveError?.response?.data?.detail ||
            t('chatArtifacts.drawio.saveError', 'The diagram could not be saved.');
          setError(detail);
          // Keeps the editor's changes marked as unsaved, so the user can try again.
          post({ action: 'status', message: detail, modified: true });
        } finally {
          savingRef.current = false;
          if (!cancelled) setSaving(false);
        }
      } else if (message?.event === 'exit') {
        handlersRef.current.onClose();
      }
    };

    window.addEventListener('message', onMessage);
    const timer = window.setTimeout(() => {
      if (!ready && !cancelled)
        setStatus(current => (current === 'loading' ? 'noEditor' : current));
    }, READY_TIMEOUT_MS);
    return () => {
      cancelled = true;
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
    };
  }, [isOpen, editorOrigin, title, t]);

  const announce = useAnnounce();
  const problem =
    status === 'loadFailed'
      ? t('chatArtifacts.drawio.loadFailed', 'The diagram could not be loaded.')
      : status === 'noEditor'
        ? t(
            'chatArtifacts.drawio.noEditor',
            'The draw.io editor did not open. Ask your administrator to check the editor address under Admin → Artifacts.'
          )
        : '';

  // Said through the page's one live region, not a region of its own.
  const said = problem || error || (saving ? t('chatArtifacts.drawio.saving', 'Saving…') : '');
  useEffect(() => {
    if (said) announce(said);
  }, [said, announce]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      // Once the editor shows the diagram, closing here may lose changes:
      // ask first. draw.io's own Exit closes at once.
      isDirty={status === 'ready'}
      dirtyTitle={title}
      closeOnBackdropClick={false}
      initialFocusRef={headingRef}
      labelledBy="drawio-editor-title"
      zIndexClassName="z-[70]"
      maxWidthClassName="max-w-none"
      maxHeightClassName="max-h-none"
      overlayPaddingClassName="p-2 sm:p-4"
      panelClassName="h-full"
    >
      {({ requestClose }) => (
        <>
          <div className="flex flex-none items-center justify-between gap-4 px-4 py-2 border-b border-line">
            <h2
              id="drawio-editor-title"
              ref={headingRef}
              tabIndex={-1}
              className="min-w-0 truncate text-base font-semibold text-fg outline-hidden"
            >
              {t('chatArtifacts.drawio.dialogTitle', 'Edit {{name}} in draw.io', { name: title })}
            </h2>
            <div className="flex items-center gap-3">
              <span className="text-sm text-fg-tertiary">
                {saving
                  ? t('chatArtifacts.drawio.saving', 'Saving…')
                  : status === 'ready'
                    ? t(
                        'chatArtifacts.drawio.hint',
                        'Save & Exit keeps your changes as a new file next to the original.'
                      )
                    : ''}
              </span>
              <button
                type="button"
                onClick={requestClose}
                aria-label={t('common.close', 'Close')}
                className="p-1.5 rounded-lg text-fg-muted hover:text-fg-secondary hover:bg-subtle"
                data-testid="drawio-editor-close"
              >
                <Icon name="x" size="sm" />
              </button>
            </div>
          </div>
          {(problem || error) && (
            <p className="flex-none bg-danger-subtle px-4 py-2 text-sm text-danger-strong">
              {problem || error}
            </p>
          )}
          {frameUrl && status !== 'loadFailed' && (
            <iframe
              ref={frameRef}
              src={frameUrl}
              title={t('chatArtifacts.drawio.frameTitle', 'draw.io editor')}
              className="w-full flex-1 min-h-0 border-0 bg-white"
              allow="clipboard-read; clipboard-write"
              referrerPolicy="no-referrer"
              data-testid="drawio-editor-frame"
            />
          )}
        </>
      )}
    </Modal>
  );
}
