// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../../../shared/components/Modal';
import Icon from '../../../shared/components/Icon';
import IFinderBrowser from '../../ifinder-browser/components/IFinderBrowser';
import useItemDialogTabLayout from '../../projects/hooks/useItemDialogTabLayout';
import {
  itemDialogHeaderClassName,
  itemDialogModalSizing
} from '../../projects/utils/itemDialogLayout';

const TITLE_ID = 'ifinder-chat-attach-title';

/** The wide sheet of the project's iFinder tab: the browser needs the room. */
const SIZING = itemDialogModalSizing({ wide: true, enabled: true });

const FOCUS_RING =
  'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

/**
 * "Attach from iFinder": the iFinder browser in a dialog over the chat, with
 * the chat as its destination (`buildChatDestination`). It is its own lazy
 * chunk, so nobody loads the browser who does not open it.
 *
 * - The browser reports its layout (a compact header while the results
 *   scroll), what is selected (Escape and ✕ ask before the selection is
 *   discarded) and whether an attach runs (the dialog does not close then),
 *   as in the project's add dialog (`useItemDialogTabLayout`).
 * - Once the documents or the search are attached the dialog closes; the
 *   files are in the composer by then.
 *
 * @param {Object} props
 * @param {boolean} props.isOpen
 * @param {() => void} props.onClose
 * @param {import('../../ifinder-browser/destinations/chatDestination').ChatDestination} props.destination
 * @param {string} props.userId - The browser starts afresh for another user.
 * @param {string} [props.title] - The dialog's title; the chat's "Attach from iFinder" by default
 *   (a workflow's file input names its own).
 * @returns {JSX.Element|null}
 */
export default function IFinderChatAttachDialog({ isOpen, onClose, destination, userId, title }) {
  const { t } = useTranslation();
  const layout = useItemDialogTabLayout('ifinder');
  const [busy, setBusy] = useState(false);
  const closeUnlessBusy = () => {
    if (!busy) onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={closeUnlessBusy}
      {...SIZING}
      labelledBy={TITLE_ID}
      isDirty={layout.isDirty && !busy}
      dirtyTitle={layout.dirtyTitle}
      dirtyMessage={layout.dirtyMessage}
    >
      {({ requestClose }) => (
        <>
          <div
            className={itemDialogHeaderClassName(layout.compact)}
            data-testid="ifinder-chat-attach-header"
            data-compact={layout.compact ? 'true' : 'false'}
          >
            <h3
              id={TITLE_ID}
              className={`min-w-0 truncate pr-10 font-medium text-fg ${
                layout.compact ? 'text-base' : 'text-lg'
              }`}
            >
              {title || t('ifinderBrowser.chatAttach.title')}
            </h3>
            <button
              type="button"
              onClick={requestClose}
              aria-label={t('common.close', 'Close')}
              className={`${
                layout.compact ? 'ml-auto shrink-0' : 'absolute top-4 right-4'
              } inline-flex items-center justify-center rounded-md p-1.5 text-fg-tertiary hover:bg-subtle ${FOCUS_RING} pointer-coarse:min-h-11 pointer-coarse:min-w-11`}
              data-testid="ifinder-chat-attach-close"
            >
              <Icon name="x-mark" size="sm" aria-hidden="true" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col" data-testid="ifinder-chat-attach">
            <IFinderBrowser
              key={userId}
              userId={userId}
              destination={destination}
              onAdded={(_outcome, { leaving = false } = {}) => {
                if (!leaving) onClose();
              }}
              onSearchKept={onClose}
              onBusyChange={setBusy}
              onDirtyChange={layout.onDirtyChange}
              onCompactChange={layout.onCompactChange}
              onCancel={requestClose}
            />
          </div>
        </>
      )}
    </Modal>
  );
}
