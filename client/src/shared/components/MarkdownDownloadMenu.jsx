// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { buttonClassName } from './Button';
import Icon from './Icon';
import {
  exportAsMarkdown,
  exportAsHTML,
  exportAsPDF,
  exportAsDOCX
} from '../utils/markdownExports';

/**
 * Compact ⬇ Download ▾ dropdown that operates on an in-memory markdown
 * string (no server round-trip). Used by the workflow execution page and
 * any other surface that already has the rendered report in memory.
 *
 * Renders four format options: Markdown / HTML / PDF (rendered on the server) /
 * Word (.docx). While a conversion is in flight the trigger shows a
 * spinner-y placeholder so the user knows the click registered.
 *
 * @param {Object} props
 * @param {string} props.content    The markdown body to export
 * @param {string} props.name       Suggested filename (without extension)
 * @param {string} [props.size]     'sm' (default) or 'md'; 'button' looks like a secondary
 *   small `Button` with a translated "Download" label, for a card's action row
 * @param {Function} [props.onError]
 */
function MarkdownDownloadMenu({ content, name, size = 'sm', onError }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const handler = e => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  async function run(fn) {
    setOpen(false);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      if (onError) onError(err);
      else console.error('Download failed', err);
    } finally {
      setBusy(false);
    }
  }

  const { t } = useTranslation();
  const asButton = size === 'button';
  const triggerClass = asButton
    ? buttonClassName({ variant: 'secondary', size: 'sm' })
    : size === 'md'
      ? 'text-xs px-2 py-1 border border-indigo-300 dark:border-indigo-700 rounded-sm text-indigo-700 dark:text-indigo-300 hover:bg-primary-subtle disabled:opacity-50'
      : 'text-xs px-1.5 py-0.5 border border-indigo-300 dark:border-indigo-700 rounded-sm text-indigo-700 dark:text-indigo-300 hover:bg-primary-subtle disabled:opacity-50';

  return (
    <div className="relative inline-block" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        disabled={busy}
        className={triggerClass}
        title={asButton ? undefined : 'Download as…'}
        aria-expanded={asButton ? open : undefined}
      >
        {asButton ? (
          <>
            <Icon name="download" className="w-4 h-4" aria-hidden="true" />
            {busy ? '…' : t('common.download', 'Download')}
            <Icon name="chevron-down" className="w-3 h-3" aria-hidden="true" />
          </>
        ) : busy ? (
          '…'
        ) : (
          '⬇ download ▾'
        )}
      </button>
      {open && (
        <div className="absolute right-0 mt-1 w-48 bg-surface border border-line rounded-sm shadow-lg z-20">
          <button
            type="button"
            onClick={() => run(() => exportAsMarkdown(content, name))}
            className="block w-full text-left px-3 py-1.5 text-sm hover:bg-subtle dark:text-fg-emphasis"
          >
            Markdown (.md)
          </button>
          <button
            type="button"
            onClick={() => run(() => exportAsHTML(content, name))}
            className="block w-full text-left px-3 py-1.5 text-sm hover:bg-subtle dark:text-fg-emphasis"
          >
            HTML (.html)
          </button>
          <button
            type="button"
            onClick={() => run(() => exportAsPDF(content, name))}
            className="block w-full text-left px-3 py-1.5 text-sm hover:bg-subtle dark:text-fg-emphasis"
          >
            PDF (.pdf)
          </button>
          <button
            type="button"
            onClick={() => run(() => exportAsDOCX(content, name))}
            className="block w-full text-left px-3 py-1.5 text-sm hover:bg-subtle dark:text-fg-emphasis"
          >
            Word (.docx)
          </button>
        </div>
      )}
    </div>
  );
}

export default MarkdownDownloadMenu;
