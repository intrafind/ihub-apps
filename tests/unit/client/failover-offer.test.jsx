// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The model was busy or down and the server offers another one (#4516, failover
 * mode `ask`): the offer names both models, "Answer with …" sends the question
 * to the offered model, "Try again" to the same one. The offer reaches the
 * message as `failureDiagnostics.failoverModel`, live and stored; a run that
 * another model answered names it on `run/ended`.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

const en = require('../../../shared/i18n/en.json');
const de = require('../../../shared/i18n/de.json');

let mockLanguage = 'en';
const lookup = (key, language) =>
  key.split('.').reduce((node, part) => node?.[part], language === 'de' ? de : en);
const mockT = (key, defaultOrOptions, maybeOptions) => {
  const options = typeof defaultOrOptions === 'object' ? defaultOrOptions : maybeOptions;
  let text = String(
    lookup(key, mockLanguage) ??
      (typeof defaultOrOptions === 'string' ? defaultOrOptions : options?.defaultValue || key)
  );
  for (const [name, value] of Object.entries(options || {})) {
    text = text.replaceAll(`{{${name}}}`, String(value));
  }
  return text;
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT, i18n: { language: mockLanguage } })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid="icon" data-name={name} />
}));
jest.mock('../../../client/src/api', () => ({ __esModule: true }));

const FailoverOffer = require('../../../client/src/features/chat/components/FailoverOffer').default;
const { failureDiagnostics } = require('../../../client/src/features/chat/utils/failureCause');
const { createStreamState, getRun, reduceRunEvents } = require('../../../shared/run/runReducer.js');

const MODELS = [
  { id: 'eu-gpt', name: { en: 'EU-GPT' } },
  { id: 'onprem', name: { en: 'Mistral on site', de: 'Mistral intern' } }
];

afterEach(() => {
  mockLanguage = 'en';
});

describe('the failover offer', () => {
  it('names both models and answers with the offered one', () => {
    const onAccept = jest.fn();
    const onRetry = jest.fn();
    render(
      <FailoverOffer
        requestedModelId="eu-gpt"
        offeredModelId="onprem"
        models={MODELS}
        onAccept={onAccept}
        onRetry={onRetry}
      />
    );
    expect(screen.getByTestId('failover-offer')).toHaveTextContent(
      'EU-GPT is busy or not reachable right now. Mistral on site can answer instead.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Answer with Mistral on site' }));
    expect(onAccept).toHaveBeenCalledWith({ always: false });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('passes on "every time in this chat" when the person ticks it', () => {
    const onAccept = jest.fn();
    render(
      <FailoverOffer
        requestedModelId="eu-gpt"
        offeredModelId="onprem"
        models={MODELS}
        onAccept={onAccept}
      />
    );
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'Every time in this chat: switch to another model on its own when one is busy'
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Answer with Mistral on site' }));
    expect(onAccept).toHaveBeenCalledWith({ always: true });
  });

  it('says it in German and without "Try again" where the chat cannot send again', () => {
    mockLanguage = 'de';
    render(
      <FailoverOffer
        requestedModelId="eu-gpt"
        offeredModelId="onprem"
        models={MODELS}
        onAccept={() => {}}
      />
    );
    expect(screen.getByRole('button', { name: 'Mit Mistral intern antworten' })).toBeVisible();
    expect(screen.queryByTestId('failover-retry')).toBeNull();
  });
});

describe('where the offer comes from', () => {
  it('reads failoverModel from the error, with or without a cause', () => {
    expect(failureDiagnostics({ failureCause: 'serverError', failoverModel: 'onprem' })).toEqual({
      messageKey: 'serverError',
      failoverModel: 'onprem'
    });
    expect(failureDiagnostics({ failoverModel: 'onprem' })).toEqual({ failoverModel: 'onprem' });
    expect(failureDiagnostics({ message: 'x' })).toBeNull();
  });
});

describe('a run another model answered', () => {
  const env = (seq, type, data) => ({
    v: 2,
    seq,
    runId: 'run-1',
    ts: new Date(Date.UTC(2026, 11, 21, 12, 0, seq)).toISOString(),
    type,
    data
  });

  it('names the model that answered and why on run/ended', () => {
    const state = reduceRunEvents(createStreamState('chat-1'), [
      env(1, 'run/started', { kind: 'chat', model: 'eu-gpt', refs: { chatId: 'chat-1' } }),
      env(2, 'run/ended', {
        status: 'completed',
        finishReason: 'stop',
        model: 'onprem',
        failover: { requested: 'eu-gpt', reason: 'overloaded', mode: 'auto' }
      })
    ]);
    const run = getRun(state, 'run-1');
    expect(run.model).toBe('onprem');
    expect(run.failover).toEqual({ requested: 'eu-gpt', reason: 'overloaded', mode: 'auto' });
  });
});
