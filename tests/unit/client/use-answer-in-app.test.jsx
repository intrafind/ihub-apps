// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Use in app…" on an answer: which answers offer it, what is handed to the server to copy, and
 * how the receiving chat says where the file comes from (the composer chip and the card of the
 * sent message read the same origin).
 */
import {
  CHAT_ANSWER_SOURCE,
  answerAttachment,
  canUseAnswerInApp,
  appsAcceptingFile
} from '../../../client/src/features/chat/utils/useInApp';
import {
  answerOriginLabel,
  answerOriginOf
} from '../../../client/src/features/upload/utils/answerOrigin';
import { toAttachmentViews } from '../../../client/src/features/chat/messageAttachments/attachmentViews';

const t = (key, fallback, values = {}) =>
  String(fallback).replace(/\{\{(\w+)\}\}/g, (_, name) => values[name] ?? '');

describe('canUseAnswerInApp', () => {
  it('offers a finished answer with text', () => {
    expect(canUseAnswerInApp({ role: 'assistant', content: 'Done.' })).toBe(true);
  });

  it('does not offer a question, an error, an answer still written, or an empty one', () => {
    expect(canUseAnswerInApp({ role: 'user', content: 'Hi' })).toBe(false);
    expect(canUseAnswerInApp({ role: 'assistant', content: 'x', error: true })).toBe(false);
    expect(canUseAnswerInApp({ role: 'assistant', content: 'x', loading: true })).toBe(false);
    expect(canUseAnswerInApp({ role: 'assistant', content: '  ' })).toBe(false);
    expect(canUseAnswerInApp(null)).toBe(false);
  });
});

describe('answerAttachment', () => {
  it('names a reloaded answer by its stored id, in its chat', () => {
    const attachment = answerAttachment(
      { chatId: 'chat-1' },
      { id: 'a-1', serverId: 'a-1', content: 'Grüße' }
    );
    expect(attachment.source).toEqual({
      kind: CHAT_ANSWER_SOURCE,
      ref: { chatId: 'chat-1', messageId: 'a-1' }
    });
    expect(attachment.mimeType).toBe('text/markdown');
    expect(attachment.bytes).toBe(7);
  });

  it('names an answer of this session by its exchange id, and one of a share by the share', () => {
    expect(
      answerAttachment({ chatId: 'chat-1' }, { id: 'msg-1', content: 'x' }).source.ref
    ).toEqual({ chatId: 'chat-1', messageId: 'msg-1' });
    expect(
      answerAttachment({ shareId: 'shr_1', chatId: 'ignored' }, { id: 'a-1', content: 'x' }).source
        .ref
    ).toEqual({ shareId: 'shr_1', messageId: 'a-1' });
  });

  it('is nothing without a place or an id', () => {
    expect(answerAttachment(null, { id: 'a-1' })).toBeNull();
    expect(answerAttachment({ chatId: 'chat-1' }, {})).toBeNull();
  });

  it('is offered to the apps that take Markdown files', () => {
    const docs = { id: 'docs', upload: { fileUpload: { enabled: true } } };
    const pdfOnly = {
      id: 'pdf-only',
      upload: { fileUpload: { enabled: true, supportedFormats: ['application/pdf'] } }
    };
    const attachment = answerAttachment({ chatId: 'c' }, { id: 'a', content: 'x' });
    expect(appsAcceptingFile([docs, pdfOnly], attachment).map(app => app.id)).toEqual(['docs']);
  });
});

describe('the origin of an answer file', () => {
  const origin = {
    appId: 'summarizer',
    appName: { en: 'Summarizer', de: 'Zusammenfasser' },
    chatTitle: 'Quarterly figures',
    answeredAt: '2026-12-16T18:02:00.000Z'
  };

  it('is read from the composer entry, a message descriptor or a stored file', () => {
    expect(answerOriginOf({ answerOrigin: origin })).toBe(origin);
    expect(answerOriginOf({ answer: origin })).toBe(origin);
    expect(answerOriginOf({ meta: { answer: origin } })).toBe(origin);
    expect(answerOriginOf({ fileName: 'brief.pdf' })).toBeNull();
  });

  it('says the app in the page language, the chat and the time', () => {
    const label = answerOriginLabel(origin, t, 'de');
    expect(label).toMatch(/^Answer from Zusammenfasser · “Quarterly figures” · /);
    expect(label).toMatch(/2026/);
  });

  it('falls back to the app id, and says when the chat was shared', () => {
    expect(answerOriginLabel({ appId: 'x', shared: true }, t)).toBe(
      'Answer from x · shared with you'
    );
    expect(answerOriginLabel({}, t)).toBe('Answer from a chat');
    expect(answerOriginLabel(null, t)).toBeNull();
  });

  it('rides on the card of a sent message, live and stored', () => {
    const [live] = toAttachmentViews({
      live: {
        fileData: [
          {
            type: 'document',
            fileName: 'Quarterly figures.md',
            fileId: 'f1',
            serverStored: true,
            answerOrigin: origin
          }
        ]
      }
    });
    expect(live.answer).toBe(origin);
    const [stored] = toAttachmentViews({
      stored: [{ id: 'f1', type: 'text/markdown', name: 'Quarterly figures.md', answer: origin }]
    });
    expect(stored.answer).toBe(origin);
    const [plain] = toAttachmentViews({ stored: [{ id: 'f2', type: 'application/pdf' }] });
    expect(plain.answer).toBeNull();
  });
});
