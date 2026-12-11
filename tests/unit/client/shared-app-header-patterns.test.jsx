// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import SharedAppHeader from '../../../client/src/features/apps/components/SharedAppHeader';

/**
 * The app page's header follows the internal switch `features.intrafindLook`:
 * on, the calm `ChatPageHeader` (#4225) with the props it needs; off, today's
 * `ChatHeader`.
 */

let mockFamily = false;
jest.mock('../../../client/src/shared/hooks/useFamilyPatterns', () => ({
  __esModule: true,
  default: () => mockFamily
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => fallback || key })
}));
jest.mock('react-router-dom', () => ({ useNavigate: () => jest.fn() }));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/features/apps/components/AppConfigForm', () => () => null);
let mockPageHeaderProps = null;
jest.mock('../../../client/src/features/chat/components/ChatPageHeader', () => props => {
  mockPageHeaderProps = props;
  return <div data-testid="chat-page-header" />;
});
jest.mock('../../../client/src/features/chat/components/ChatHeader', () => () => (
  <div data-testid="chat-header" />
));

const props = {
  app: { id: 'chat', name: 'Chat' },
  appId: 'chat',
  chatId: 'c1',
  chatStored: true,
  showSourcesButton: true,
  sourcesOpen: true,
  onToggleSources: jest.fn(),
  onChatDeleted: jest.fn(),
  onToggleConfig: jest.fn()
};

describe('SharedAppHeader', () => {
  it('renders today’s header with the switch off', () => {
    mockFamily = false;
    render(<SharedAppHeader {...props} />);
    expect(screen.getByTestId('chat-header')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-page-header')).not.toBeInTheDocument();
  });

  it('renders the calm header with the switch on, with the chat and workspace props', () => {
    mockFamily = true;
    render(<SharedAppHeader {...props} />);
    expect(screen.getByTestId('chat-page-header')).toBeInTheDocument();
    expect(mockPageHeaderProps).toMatchObject({
      chatStored: true,
      showSourcesButton: true,
      sourcesOpen: true,
      onToggleSources: props.onToggleSources,
      onChatDeleted: props.onChatDeleted
    });
  });

  it('offers no rename, delete or Sources in canvas mode', () => {
    mockFamily = true;
    render(<SharedAppHeader {...props} mode="canvas" />);
    expect(mockPageHeaderProps).toMatchObject({ chatStored: false, showSourcesButton: false });
  });
});
