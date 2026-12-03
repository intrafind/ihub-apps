// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Clipboard writes that also work where the Clipboard API does not.
 *
 * Browsers offer `navigator.clipboard` only in secure contexts: over HTTPS or
 * on localhost. iHub opened over plain HTTP by host name
 * (http://intranet-host:3000) has none, and every Copy button that called it
 * directly did nothing, or claimed it had copied. These helpers try the
 * Clipboard API first and fall back to `document.execCommand('copy')`, which
 * works in an insecure context as long as it runs from a click or key press.
 *
 * Both resolve when the text is on the clipboard and reject when it is not,
 * like `navigator.clipboard.writeText`, so a caller shows "Copied" only after
 * an awaited write.
 *
 * @module shared/utils/clipboard
 */

/** @returns {Clipboard|null} The Clipboard API, when the page has it. */
function clipboardApi() {
  // The one place that reads it; everything else goes through this module.
  // eslint-disable-next-line no-restricted-properties
  return typeof navigator !== 'undefined' && navigator.clipboard ? navigator.clipboard : null;
}

/**
 * Copy through a selection and `execCommand('copy')`. A hidden read-only
 * textarea holds the plain text; with `html`, a copy listener also puts the
 * HTML on the clipboard. Focus and the page's own selection come back after.
 *
 * @param {string} plain
 * @param {string|null} html
 * @returns {boolean} Whether the browser reports the copy as done
 */
function copyThroughSelection(plain, html) {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;

  const active = document.activeElement;
  const selection = document.getSelection?.();
  const ranges = [];
  for (let i = 0; i < (selection?.rangeCount || 0); i++) ranges.push(selection.getRangeAt(i));

  const textarea = document.createElement('textarea');
  textarea.value = plain;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  const onCopy = event => {
    if (!html || !event.clipboardData) return;
    event.clipboardData.setData('text/html', html);
    event.clipboardData.setData('text/plain', plain);
    event.preventDefault();
  };

  document.body.appendChild(textarea);
  document.addEventListener('copy', onCopy);
  try {
    // execCommand copies the selection of the focused element.
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, plain.length);
    return document.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    document.removeEventListener('copy', onCopy);
    textarea.remove();
    if (selection && ranges.length > 0) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
    if (active && typeof active.focus === 'function' && active !== document.body) {
      active.focus({ preventScroll: true });
    }
  }
}

/**
 * Put plain text on the clipboard.
 *
 * @param {string} text
 * @returns {Promise<void>} Resolves once copied; rejects when nothing was copied
 */
export async function writeClipboardText(text) {
  const plain = text == null ? '' : String(text);
  const api = clipboardApi();
  let apiError = null;
  if (typeof api?.writeText === 'function') {
    try {
      await api.writeText(plain);
      return;
    } catch (error) {
      // Refused (no permission, the document lost focus): try the fallback.
      apiError = error;
    }
  }
  if (copyThroughSelection(plain, null)) return;
  throw apiError || new Error('The clipboard is not available');
}

/**
 * Put rich text on the clipboard, with a plain-text alternative for targets
 * that do not take HTML.
 *
 * @param {string} html
 * @param {string} plain
 * @returns {Promise<void>} Resolves once copied; rejects when nothing was copied
 */
export async function writeClipboardHtml(html, plain) {
  const text = plain == null ? '' : String(plain);
  const api = clipboardApi();
  let apiError = null;
  if (typeof api?.write === 'function' && typeof ClipboardItem === 'function') {
    try {
      await api.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' })
        })
      ]);
      return;
    } catch (error) {
      apiError = error;
    }
  }
  if (copyThroughSelection(text, html)) return;
  // Without rich copy, the plain text is still worth having.
  try {
    await writeClipboardText(text);
  } catch (error) {
    throw apiError || error;
  }
}
