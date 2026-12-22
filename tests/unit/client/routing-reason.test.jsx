// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { describe, it, expect } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

const en = require('../../../shared/i18n/en.json');
const de = require('../../../shared/i18n/de.json');

const mockT = (key, defaultOrOptions, maybeOptions) => {
  const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions;
  const found = key.split('.').reduce((node, part) => node?.[part], en);
  let text = String(found ?? (typeof defaultOrOptions === 'string' ? defaultOrOptions : key));
  for (const [name, value] of Object.entries(options || {})) {
    text = text.replaceAll(`{{${name}}}`, String(value));
  }
  return text;
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: 'en' } })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid="icon" data-name={name} />
}));

const {
  chatLevelOf,
  levelName,
  routingSentence,
  routeName
} = require('../../../client/src/features/chat/utils/routingReason');
const ChatLevelBadge =
  require('../../../client/src/features/chat/components/ChatLevelBadge').default;

const ROUTER = {
  id: 'auto',
  router: true,
  name: { en: 'Automatic' },
  levels: [
    { id: 'public', name: { en: 'Public' } },
    { id: 'internal', name: { en: 'Internal' } },
    { id: 'confidential', name: { en: 'Confidential' } }
  ]
};

describe('the level of a chat', () => {
  it('is the highest level any answer ran at', () => {
    const messages = [
      { role: 'assistant', routing: { level: 'internal' } },
      { role: 'assistant', routing: { level: 'confidential' } },
      { role: 'assistant', routing: { level: 'public' } },
      { role: 'assistant' }
    ];
    expect(chatLevelOf(messages, ROUTER)).toBe('confidential');
    expect(chatLevelOf([{ role: 'assistant' }], ROUTER)).toBeNull();
  });

  it('is named by its configured name, else by its id', () => {
    expect(levelName(ROUTER, 'internal', 'en')).toBe('Internal');
    expect(levelName(ROUTER, 'renamed', 'en')).toBe('renamed');
  });

  it('shows in the header with a lock above the lowest level only', () => {
    const { rerender } = render(
      <ChatLevelBadge
        messages={[{ role: 'assistant', routing: { level: 'public' } }]}
        models={[ROUTER]}
      />
    );
    expect(screen.queryByTestId('chat-level-badge')).toBeNull();
    rerender(
      <ChatLevelBadge
        messages={[{ role: 'assistant', routing: { level: 'confidential' } }]}
        models={[ROUTER]}
      />
    );
    expect(screen.getByTestId('chat-level-badge')).toHaveTextContent('Confidential');
    expect(screen.getByTestId('chat-level-badge')).toHaveAttribute(
      'title',
      'This chat counts as Confidential. Only models cleared for it answer.'
    );
  });
});

describe('the reason sentence', () => {
  const say = routing => routingSentence(routing, ROUTER, 'Mistral', mockT, 'en');

  it('names the kinds of findings, never a value', () => {
    expect(say({ level: 'confidential', because: 'rule', kinds: ['iban'] })).toBe(
      `Automatic chose Mistral for this message. Your chat counts as Confidential because it holds ${en.guardrails.kinds.iban}.`
    );
  });

  it('has a sentence for every reason the server sends', () => {
    for (const because of ['keyword', 'app', 'group', 'chat', 'unsure', 'policy', null]) {
      const text = say({ level: 'internal', because, kinds: [] });
      expect(text).not.toMatch(/modelRouting\./);
    }
    expect(say({ level: 'public', because: null, kinds: [], sticky: true })).toMatch(
      /stays on this model/
    );
  });

  it('names the route a pattern or the judge chose, never the default route', () => {
    const router = { ...ROUTER, routes: [{ id: 'code', name: { en: 'Programming' } }] };
    const sayRoute = route =>
      routingSentence(
        { level: 'public', because: null, kinds: [], route },
        router,
        'Coder',
        mockT,
        'en'
      );
    expect(sayRoute({ id: 'code', source: 'pattern' })).toBe(
      'Automatic chose Coder for this message. Your message is about Programming, and this model is meant for it. Nothing in your chat needed a stricter model.'
    );
    expect(sayRoute({ id: 'code', source: 'judge' })).toMatch(/about Programming/);
    expect(sayRoute({ id: null, source: 'default' })).not.toMatch(/about/);
    expect(sayRoute({ id: 'gone', source: 'pattern' })).not.toMatch(/about/);
    expect(routeName(router, { id: 'code', source: 'default' }, 'en')).toBe('');
  });

  it('every string exists in English and German', () => {
    const keysOf = (node, prefix = '') =>
      Object.entries(node).flatMap(([key, value]) =>
        typeof value === 'object' ? keysOf(value, `${prefix}${key}.`) : [`${prefix}${key}`]
      );
    expect(keysOf(de.modelRouting).sort()).toEqual(keysOf(en.modelRouting).sort());
  });
});
