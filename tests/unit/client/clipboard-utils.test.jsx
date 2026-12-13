// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { writeClipboardHtml, writeClipboardText } from '../../../client/src/shared/utils/clipboard';

/**
 * Clipboard writes over plain HTTP. Browsers offer `navigator.clipboard` only
 * in secure contexts; the helpers fall back to `execCommand('copy')` and reject
 * when nothing was copied, so no button claims a copy that did not happen.
 */

const originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard');
const originalExecCommand = document.execCommand;

function setClipboard(value) {
  Object.defineProperty(window.navigator, 'clipboard', { value, configurable: true });
}

/** An execCommand that fires the copy event the way a browser does. */
function fakeExecCommand(result = true) {
  const clipboardData = { setData: jest.fn() };
  const exec = jest.fn(command => {
    if (command !== 'copy') return false;
    const event = new Event('copy', { cancelable: true });
    event.clipboardData = clipboardData;
    document.dispatchEvent(event);
    return result;
  });
  document.execCommand = exec;
  return { exec, clipboardData };
}

afterEach(() => {
  if (originalClipboard) Object.defineProperty(window.navigator, 'clipboard', originalClipboard);
  else delete window.navigator.clipboard;
  document.execCommand = originalExecCommand;
  delete globalThis.ClipboardItem;
  document.body.innerHTML = '';
});

describe('writeClipboardText', () => {
  test('uses the Clipboard API where the page has it', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const { exec } = fakeExecCommand();

    await writeClipboardText('hello');

    expect(writeText).toHaveBeenCalledWith('hello');
    expect(exec).not.toHaveBeenCalled();
  });

  test('without the Clipboard API (plain HTTP) it copies through a selection', async () => {
    setClipboard(undefined);
    let copiedValue = null;
    const exec = jest.fn(() => {
      copiedValue = document.activeElement?.value ?? null;
      return true;
    });
    document.execCommand = exec;

    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();

    await writeClipboardText('http://intranet-host:3000/manifest.xml');

    expect(exec).toHaveBeenCalledWith('copy');
    expect(copiedValue).toBe('http://intranet-host:3000/manifest.xml');
    // The helper leaves nothing behind and gives the focus back.
    expect(document.querySelector('textarea')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  test('a refused Clipboard API also falls back', async () => {
    setClipboard({ writeText: jest.fn().mockRejectedValue(new Error('NotAllowedError')) });
    const { exec } = fakeExecCommand(true);

    await expect(writeClipboardText('x')).resolves.toBeUndefined();
    expect(exec).toHaveBeenCalledWith('copy');
  });

  test('rejects when nothing could be copied', async () => {
    const refusal = new Error('NotAllowedError');
    setClipboard({ writeText: jest.fn().mockRejectedValue(refusal) });
    fakeExecCommand(false);
    await expect(writeClipboardText('x')).rejects.toBe(refusal);

    setClipboard(undefined);
    document.execCommand = undefined;
    await expect(writeClipboardText('x')).rejects.toThrow('The clipboard is not available');
  });
});

describe('writeClipboardHtml', () => {
  test('writes HTML and plain text through the Clipboard API where it can', async () => {
    const write = jest.fn().mockResolvedValue(undefined);
    setClipboard({ write, writeText: jest.fn() });
    globalThis.ClipboardItem = jest.fn(function ClipboardItem(items) {
      this.items = items;
    });

    await writeClipboardHtml('<b>hi</b>', 'hi');

    expect(write).toHaveBeenCalledTimes(1);
    expect(Object.keys(write.mock.calls[0][0][0].items)).toEqual(['text/html', 'text/plain']);
  });

  test('without the Clipboard API it puts both types on the copy event', async () => {
    setClipboard(undefined);
    const { clipboardData } = fakeExecCommand(true);

    await writeClipboardHtml('<b>hi</b>', 'hi');

    expect(clipboardData.setData).toHaveBeenCalledWith('text/html', '<b>hi</b>');
    expect(clipboardData.setData).toHaveBeenCalledWith('text/plain', 'hi');
  });

  test('rejects when neither rich nor plain copy works', async () => {
    setClipboard(undefined);
    document.execCommand = undefined;
    await expect(writeClipboardHtml('<b>hi</b>', 'hi')).rejects.toThrow();
  });
});
