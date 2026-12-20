// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { render, screen } from '@testing-library/react';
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
