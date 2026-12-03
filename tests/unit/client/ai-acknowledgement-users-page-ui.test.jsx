// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The AI acknowledgement parts of Admin → Users: the status badge names the state without a
 * version number, and the page's "AI acknowledgements" menu leaves "Request again" to the
 * EU AI Act page.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => fallback ?? key })
}));
// The hook module the component imports from loads the admin API; nothing here calls it.
jest.mock('../../../client/src/api/adminApi', () => ({ makeAdminApiCall: jest.fn() }));
jest.mock('../../../client/src/shared/contexts/platformConfigContextValue', () => ({
  usePlatformConfig: () => ({ platformConfig: {} })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid={`icon-${name}`} />
}));

import {
  AiAcknowledgementActions,
  AiAcknowledgementCell
} from '../../../client/src/features/admin/components/AiAcknowledgementActions';

describe('the status badge', () => {
  const user = { aiAcknowledgements: [{ version: 3, acknowledgedAt: '2026-11-30T10:00:00Z' }] };

  test.each([
    ['acknowledged', 'Acknowledged'],
    ['outdated', 'Outdated'],
    ['never', 'Not acknowledged']
  ])('%s reads "%s" and shows no version', (status, label) => {
    const { container } = render(<AiAcknowledgementCell user={user} status={status} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/v\d/);
  });

  test('an acknowledgement keeps its date', () => {
    render(<AiAcknowledgementCell user={user} status="acknowledged" />);
    expect(
      screen.getByText(new Date('2026-11-30T10:00:00Z').toLocaleDateString())
    ).toBeInTheDocument();
  });
});

describe('the AI acknowledgements menu', () => {
  const admin = {
    settings: { enabled: true, masterOn: true, requiredVersion: 1 },
    busy: false,
    dialogProps: null,
    closeDialog: jest.fn(),
    exportCsv: jest.fn(),
    askRequestAgain: jest.fn(),
    askRemoveAll: jest.fn()
  };
  const entries = () => {
    fireEvent.click(screen.getByRole('button', { name: 'AI acknowledgements' }));
    return screen.getAllByRole('menuitem').map(item => item.textContent);
  };

  test('offers "Request again" by default, as on the EU AI Act page', () => {
    render(<AiAcknowledgementActions admin={admin} confirmedCount={2} />);
    expect(entries()).toEqual(['Export CSV', 'Request again', 'Remove all']);
  });

  test('leaves it out where the page asks it to, as the users page does', () => {
    render(<AiAcknowledgementActions admin={admin} confirmedCount={2} showRequestAgain={false} />);
    expect(entries()).toEqual(['Export CSV', 'Remove all']);
  });
});
