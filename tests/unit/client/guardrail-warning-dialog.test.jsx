// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import GuardrailWarningDialog from '../../../client/src/features/chat/components/GuardrailWarningDialog';
import GuardrailOverrideMark from '../../../client/src/features/chat/components/GuardrailOverrideMark';

/**
 * The dialog of a message a content guardrail warned about or refused, and
 * the mark under a message sent anyway (#4432 slice 4): names, kinds with
 * counts and the administrator's message, never the text; "Send anyway" only
 * where the administrator allows it, with the reason it asks for.
 */

const COUNTS = {
  'guardrails.kindCounts.iban': ['{{count}} IBAN', '{{count}} IBANs'],
  'guardrails.kindCounts.email': ['{{count}} email address', '{{count}} email addresses']
};

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key, fallback, params = {}) => {
      const options = typeof fallback === 'object' && fallback ? fallback : params;
      const plural = COUNTS[key];
      const text = plural
        ? plural[options.count === 1 ? 0 : 1]
        : typeof fallback === 'string'
          ? fallback
          : (options.defaultValue ?? key);
      return String(text).replace(/\{\{(\w+)\}\}/g, (_, name) =>
        options[name] === undefined ? '' : String(options[name])
      );
    }
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => () => null);

const details = (overrides = {}) => ({
  stage: 'input',
  guardrails: [
    {
      id: 'bank',
      name: 'Bank details',
      message: 'This message contains bank details.',
      action: 'warn',
      kinds: { iban: 1, email: 2 }
    }
  ],
  overridable: true,
  confirmation: 'v1.t.m',
  ...overrides
});

test('a warning names the guardrail, what it found and the message, and Send anyway sends the reason', () => {
  const onSendAnyway = jest.fn();
  render(
    <GuardrailWarningDialog
      code="GUARDRAIL_WARNING"
      details={details()}
      onEdit={() => {}}
      onSendAnyway={onSendAnyway}
    />
  );
  expect(screen.getByRole('dialog')).toHaveTextContent('Check your message before you send it');
  const item = screen.getByTestId('guardrail-warning-item');
  expect(item).toHaveTextContent('Content rule “Bank details”');
  expect(item).toHaveTextContent('This message contains bank details.');
  expect(item).toHaveTextContent('Found: 1 IBAN and 2 email addresses');
  fireEvent.change(screen.getByTestId('guardrail-reason'), { target: { value: ' Invoice ' } });
  fireEvent.click(screen.getByTestId('guardrail-send-anyway'));
  expect(onSendAnyway).toHaveBeenCalledWith('Invoice');
});

test('a required reason must be given before Send anyway', () => {
  const onSendAnyway = jest.fn();
  render(
    <GuardrailWarningDialog
      code="GUARDRAIL_BLOCKED"
      details={details({ reasonRequired: true })}
      onEdit={() => {}}
      onSendAnyway={onSendAnyway}
    />
  );
  expect(screen.getByRole('dialog')).toHaveTextContent('Your message was not sent');
  fireEvent.click(screen.getByTestId('guardrail-send-anyway'));
  expect(onSendAnyway).not.toHaveBeenCalled();
  const field = screen.getByTestId('guardrail-reason');
  expect(field).toHaveAttribute('aria-invalid', 'true');
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription('Say why you send it anyway.');
});

test('without the administrator allowing it there is no Send anyway, only Edit', () => {
  const onEdit = jest.fn();
  render(
    <GuardrailWarningDialog
      code="GUARDRAIL_BLOCKED"
      details={details({ overridable: undefined, confirmation: undefined })}
      onEdit={onEdit}
      onSendAnyway={() => {}}
    />
  );
  expect(screen.queryByTestId('guardrail-send-anyway')).toBeNull();
  expect(screen.queryByTestId('guardrail-reason')).toBeNull();
  fireEvent.click(screen.getByTestId('guardrail-edit'));
  expect(onEdit).toHaveBeenCalled();
});

test('the mark under a message sent anyway names the guardrail, the counts and the reason', () => {
  render(
    <GuardrailOverrideMark
      overrides={[
        {
          guardrailId: 'bank',
          name: 'Bank details',
          action: 'warn',
          kinds: { iban: 1 },
          reason: 'Invoice',
          at: '2026-12-19T10:00:00Z'
        }
      ]}
    />
  );
  expect(screen.getByTestId('guardrail-override-mark')).toHaveTextContent(
    'Sent despite the content rule “Bank details” (1 IBAN). Reason: Invoice'
  );
});
