// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CONTROL_HEIGHT_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from './buttonClasses';

/** A footer action: one height for the outlined and the filled button. */
const ACTION_CLASS = `inline-flex items-center px-4 max-sm:px-3 ${CONTROL_HEIGHT_CLASS.footer}`;

/**
 * The footer of "Edit search" (`destination.editing`, S7): the browser is
 * browse only there, so the footer holds no selection. It shows the usage
 * meter (the edited search counted as replaced) and, on the right, Cancel and
 * the primary "Save search", which opens the search review that saves into
 * the edited item.
 *
 * While the search on screen is still the saved one (`unchanged`), "Save
 * search" is disabled and "No changes yet" stands next to it (and describes
 * it), so the user sees that the words, the scope or the filters have to
 * change first.
 *
 * Focus returns to "Save search" from the search review's "Back to search":
 * the browser passes its `keepSearchButtonRef` as `saveButtonRef`.
 *
 * @param {Object} props
 * @param {import('react').ReactNode} [props.usage] - The usage meter.
 * @param {boolean} props.unchanged - The search on screen is the saved one.
 * @param {() => void} [props.onSave] - Opens the search review; without it there
 *   is no "Save search" (the destination cannot save searches).
 * @param {() => void} [props.onCancel] - Closes the dialog (the dialog's
 *   `requestClose`); without it there is no Cancel.
 * @param {import('react').Ref<HTMLButtonElement>} [props.saveButtonRef]
 * @returns {JSX.Element|null} `null` when there is nothing to show.
 *
 * @example
 * <IFinderSearchEditBar
 *   usage={meter}
 *   unchanged={isSameSavedSearch(search.shown, editing.ref)}
 *   onSave={keepSearch}
 *   onCancel={requestClose}
 *   saveButtonRef={keepSearchButtonRef}
 * />
 */
export default function IFinderSearchEditBar({
  usage,
  unchanged,
  onSave,
  onCancel,
  saveButtonRef
}) {
  const { t } = useTranslation();
  const hintId = useId();
  if (!usage && !onSave && !onCancel) return null;
  const hintShown = Boolean(onSave) && unchanged;

  return (
    <div className="border-t border-line bg-surface px-3 py-2" data-testid="ifinder-footer">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {usage && <div className="min-w-48 flex-1">{usage}</div>}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2 max-sm:ml-0 max-sm:w-full">
          {hintShown && (
            <span
              id={hintId}
              className="text-sm text-fg-secondary"
              data-testid="ifinder-no-changes"
            >
              {t('ifinderBrowser.editSearch.noChanges')}
            </span>
          )}
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className={`${ACTION_CLASS} ${SECONDARY_BUTTON_CLASS}`}
            >
              {t('common.cancel')}
            </button>
          )}
          {onSave && (
            <button
              ref={saveButtonRef}
              type="button"
              onClick={onSave}
              disabled={unchanged}
              aria-describedby={hintShown ? hintId : undefined}
              className={`${ACTION_CLASS} ${PRIMARY_BUTTON_CLASS}`}
            >
              {t('ifinderBrowser.editSearch.save')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
