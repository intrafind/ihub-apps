// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import SharedAppHeader from '../../../client/src/features/apps/components/SharedAppHeader';

/**
 * The app page's header is the calm `ChatPageHeader` (#4225) with the props it
 * needs, on every install since iHub 5.8.
 */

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
  it('renders the calm header with the chat and workspace props', () => {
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
    render(<SharedAppHeader {...props} mode="canvas" />);
    expect(mockPageHeaderProps).toMatchObject({ chatStored: false, showSourcesButton: false });
  });
});
