// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import GuardrailNotice from '../../../client/src/features/chat/components/GuardrailNotice';

/**
 * A refused message or a withdrawn answer says which guardrail and what it
 * found (kinds, never the text); a notice without names keeps the plain line.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    // `t(key, fallback, params)`: the fallback, with `{{name}}` filled in.
    t: (key, fallback, params = {}) =>
      String(typeof fallback === 'string' ? fallback : key).replace(/\{\{(\w+)\}\}/g, (_, name) =>
        params[name] === undefined ? '' : String(params[name])
      )
  })
}));

jest.mock('../../../client/src/shared/components/Icon', () => () => null);

test('a refused message names the guardrail and what it found', () => {
  render(
    <GuardrailNotice
      notices={[
        {
          kind: 'blocked',
          stage: 'input',
          guardrails: [{ id: 'codes', name: 'Project code names' }],
          kinds: ['word'],
          message: 'Not allowed.'
        }
      ]}
    />
  );
  expect(screen.getByTestId('guardrail-notice-blocked')).toHaveTextContent(
    'Not sent to the model: the content rule “Project code names” found content that matches a rule.'
  );
});

test('a withdrawn answer lists every kind', () => {
  render(
    <GuardrailNotice
      notices={[
        {
          kind: 'blocked',
          stage: 'output',
          guardrails: [{ id: 'g', name: 'G' }],
          kinds: ['email', 'iban'],
          message: 'No.'
        }
      ]}
    />
  );
  const line = screen.getByTestId('guardrail-notice-blocked');
  expect(line).toHaveTextContent('Withdrawn: the content rule “G” found');
  expect(line).not.toHaveTextContent('No.');
});

test('a notice without names keeps the plain line', () => {
  render(<GuardrailNotice notices={[{ kind: 'blocked', message: 'No.' }]} />);
  expect(screen.getByTestId('guardrail-notice-blocked')).toHaveTextContent(
    'Withdrawn by a content rule of your organization'
  );
});

test('a masked request shows a Protected chip that opens kinds and counts', () => {
  render(
    <GuardrailNotice
      notices={[
        {
          kind: 'masked',
          stage: 'input',
          guardrails: [{ id: 'pd', name: 'Personal data' }],
          kinds: ['email', 'iban'],
          counts: { email: 2, iban: 1 },
          message: ''
        }
      ]}
    />
  );
  const chip = screen.getByRole('button', { name: /Protected/ });
  expect(chip).toHaveAttribute('aria-expanded', 'false');
  const detail = screen.getByText(/values were sent to the model as placeholders/);
  expect(detail).not.toBeVisible();
  fireEvent.click(chip);
  expect(chip).toHaveAttribute('aria-expanded', 'true');
  expect(detail).toBeVisible();
  expect(detail).toHaveTextContent(
    '3 values were sent to the model as placeholders: email addresses (2) and IBANs (1).'
  );
});

test('a masked request with a warning shows both', () => {
  render(
    <GuardrailNotice
      notices={[
        { kind: 'masked', counts: { email: 1 }, message: '' },
        { kind: 'warning', stage: 'output', message: 'Check the answer.' }
      ]}
    />
  );
  expect(screen.getByTestId('guardrail-notice-masked')).toBeInTheDocument();
  expect(screen.getByTestId('guardrail-notice-warning')).toHaveTextContent('Check the answer.');
});

test('a stopped tool call and a withheld result say so, and the answer stays', () => {
  render(
    <GuardrailNotice
      notices={[
        {
          kind: 'toolBlocked',
          stage: 'toolArguments',
          step: 1,
          callId: 'call_1',
          guardrails: [{ id: 'crm', name: 'Customer data' }],
          kinds: ['email'],
          message: 'No personal data to tools.'
        },
        {
          kind: 'toolWithheld',
          stage: 'toolResult',
          step: 1,
          callId: 'call_2',
          guardrails: [],
          kinds: [],
          message: 'Withheld.'
        }
      ]}
    />
  );
  const lines = screen.getAllByTestId('guardrail-notice-tool');
  expect(lines[0]).toHaveTextContent(
    'A tool was not run: the content rule “Customer data” found content that matches a rule in what it would have received.'
  );
  expect(lines[1]).toHaveTextContent(
    'A tool result was kept from the model by a content rule of your organization'
  );
  expect(screen.queryByTestId('guardrail-notice-blocked')).not.toBeInTheDocument();
});

test('values sent to tools as placeholders are said apart from those sent to the model', () => {
  render(
    <GuardrailNotice
      notices={[
        { kind: 'masked', stage: 'input', step: 0, counts: { email: 1 }, message: '' },
        {
          kind: 'masked',
          stage: 'toolArguments',
          step: 1,
          callId: 'call_1',
          counts: { iban: 2 },
          message: ''
        }
      ]}
    />
  );
  fireEvent.click(screen.getByRole('button'));
  const chip = screen.getByTestId('guardrail-notice-masked');
  expect(chip).toHaveTextContent(
    '1 values were sent to the model as placeholders: email addresses (1).'
  );
  expect(chip).toHaveTextContent(
    '2 values were sent to tools outside iHub as placeholders: IBANs (2).'
  );
});

test('the counts of several tool calls add up', () => {
  const call = (callId, counts) => ({
    kind: 'masked',
    stage: 'toolArguments',
    step: 1,
    callId,
    counts,
    message: ''
  });
  render(
    <GuardrailNotice notices={[call('call_1', { email: 1 }), call('call_2', { email: 1 })]} />
  );
  fireEvent.click(screen.getByRole('button'));
  expect(screen.getByTestId('guardrail-notice-masked')).toHaveTextContent(
    '2 values were sent to tools outside iHub as placeholders: email addresses (2).'
  );
});

test('a withdrawn answer keeps the lines of its tool calls', () => {
  render(
    <GuardrailNotice
      notices={[
        {
          kind: 'toolBlocked',
          stage: 'toolArguments',
          step: 1,
          callId: 'call_1',
          guardrails: [],
          kinds: [],
          message: 'Stopped.'
        },
        { kind: 'blocked', stage: 'output', guardrails: [], kinds: [], message: 'Withdrawn.' }
      ]}
    />
  );
  expect(screen.getByTestId('guardrail-notice-tool')).toBeInTheDocument();
  expect(screen.getByTestId('guardrail-notice-blocked')).toBeInTheDocument();
});

test('a model check that stopped an answer names its categories, not "found"', () => {
  render(
    <GuardrailNotice
      notices={[
        {
          kind: 'blocked',
          stage: 'input',
          checkedBy: 'modelCheck',
          categories: ['injection'],
          guardrails: [{ id: 'pi', name: 'Prompt injection' }],
          kinds: ['flagged'],
          message: 'Stopped.'
        }
      ]}
    />
  );
  const line = screen.getByTestId('guardrail-notice-blocked');
  expect(line).toHaveTextContent('Answer stopped: a safety check of');
  expect(line).toHaveTextContent('Prompt injection');
  expect(line).toHaveTextContent('(injection)');
  expect(line).not.toHaveTextContent('Not sent to the model');
});
