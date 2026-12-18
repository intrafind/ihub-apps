// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Edit in draw.io: the dialog speaks draw.io's embed protocol with the
 * editor's frame only. On `init` it sends the diagram (`load`), on `save` it
 * keeps the edit and closes, on `exit` it closes. Messages from another
 * origin or another window are ignored, and the diagram goes to the editor's
 * origin only.
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import DrawioEditorDialog from '../../../client/src/features/chat/components/DrawioEditorDialog';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'de' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const EDITOR = 'https://drawio.example.com/';
const ORIGINAL = '<mxfile><diagram/></mxfile>';
const EDITED = '<mxfile><diagram name="v2"/></mxfile>';

function renderDialog(overrides = {}) {
  const props = {
    isOpen: true,
    editorUrl: EDITOR,
    title: 'login.drawio',
    loadXml: jest.fn(() => Promise.resolve(ORIGINAL)),
    onSave: jest.fn(() => Promise.resolve()),
    onClose: jest.fn(),
    ...overrides
  };
  render(<DrawioEditorDialog {...props} />);
  const frame = screen.getByTestId('drawio-editor-frame');
  const posted = jest.spyOn(frame.contentWindow, 'postMessage').mockImplementation(() => {});
  const send = async (message, { origin = 'https://drawio.example.com', source } = {}) => {
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify(message),
          origin,
          source: source === undefined ? frame.contentWindow : source
        })
      );
    });
  };
  return { props, frame, posted, send };
}

describe('DrawioEditorDialog', () => {
  it('opens the editor in embed mode with the JSON protocol, in the UI language', () => {
    const { frame } = renderDialog();
    const url = new URL(frame.getAttribute('src'));
    expect(url.origin).toBe('https://drawio.example.com');
    expect(url.searchParams.get('embed')).toBe('1');
    expect(url.searchParams.get('proto')).toBe('json');
    expect(url.searchParams.get('lang')).toBe('de');
  });

  it('sends the diagram on init, to the editor origin only', async () => {
    const { posted, send } = renderDialog();
    await send({ event: 'init' });
    await waitFor(() => expect(posted).toHaveBeenCalled());
    const [message, targetOrigin] = posted.mock.calls[0];
    expect(targetOrigin).toBe('https://drawio.example.com');
    expect(JSON.parse(message)).toMatchObject({
      action: 'load',
      xml: ORIGINAL,
      title: 'login.drawio'
    });
  });

  it('keeps the saved diagram and closes', async () => {
    const { props, send } = renderDialog();
    await send({ event: 'init' });
    await send({ event: 'save', xml: EDITED, exit: true });
    expect(props.onSave).toHaveBeenCalledWith(EDITED);
    await waitFor(() => expect(props.onClose).toHaveBeenCalled());
  });

  it('saves once while a save is on its way', async () => {
    let finish;
    const onSave = jest.fn(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const { props, send } = renderDialog({ onSave });
    await send({ event: 'init' });
    await send({ event: 'save', xml: EDITED, exit: true });
    await send({ event: 'save', xml: EDITED, exit: true });
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(props.onClose).toHaveBeenCalled();
  });

  it('stays open and says so when saving fails', async () => {
    const onSave = jest.fn(() =>
      Promise.reject({ response: { data: { detail: 'The diagram is too large to save' } } })
    );
    const { props, posted, send } = renderDialog({ onSave });
    await send({ event: 'init' });
    await send({ event: 'save', xml: EDITED, exit: true });
    expect(await screen.findByText('The diagram is too large to save')).toBeInTheDocument();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(JSON.parse(posted.mock.calls.at(-1)[0])).toMatchObject({
      action: 'status',
      modified: true
    });
  });

  it('closes on exit', async () => {
    const { props, send } = renderDialog();
    await send({ event: 'exit', modified: false });
    expect(props.onClose).toHaveBeenCalled();
  });

  it('ignores messages from another origin or another window', async () => {
    const { props, posted, send } = renderDialog();
    await send({ event: 'init' }, { origin: 'https://evil.example.com' });
    await send({ event: 'save', xml: EDITED }, { origin: 'https://evil.example.com' });
    await send({ event: 'save', xml: EDITED }, { source: window });
    expect(posted).not.toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
  });
});
