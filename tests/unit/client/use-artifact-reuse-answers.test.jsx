// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * "Use in app…" on an answer is offered only where the copy can work: a signed-in user on an
 * installation that keeps chat files. A generated file keeps its offer, because it has a browser
 * fallback.
 */
import { renderHook } from '@testing-library/react';
import useArtifactReuse from '../../../client/src/features/chat/hooks/useArtifactReuse';

let mockAuth;
let mockPlatformConfig;

jest.mock('react-router-dom', () => ({ useNavigate: () => jest.fn() }));
jest.mock('../../../client/src/shared/contexts/authContextValue', () => ({
  useOptionalAuth: () => mockAuth
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: mockPlatformConfig })
}));
jest.mock('../../../client/src/features/projects/hooks/useProjects', () => ({
  useProjectsAvailability: () => ({ userProjectsEnabled: false })
}));
jest.mock('../../../client/src/features/chat/hooks/useImageTextRecognition', () => ({
  __esModule: true,
  default: () => ({ enabled: false })
}));

const signedIn = { isAuthenticated: true, user: { id: 'user-ada' } };

function reuse() {
  return renderHook(() => useArtifactReuse({ owner: { chatId: 'chat-1' } })).result.current;
}

describe('useArtifactReuse: answers', () => {
  beforeEach(() => {
    mockAuth = signedIn;
    mockPlatformConfig = { uploads: { enabled: true } };
  });

  it('offers an answer to a signed-in user where chat files are kept', () => {
    expect(reuse().onUseAnswerInApp).toEqual(expect.any(Function));
  });

  it('does not offer it to an anonymous user, but keeps the file offer', () => {
    mockAuth = { isAuthenticated: true, user: { id: 'anonymous' } };
    const { onUseAnswerInApp, onUseInApp } = reuse();
    expect(onUseAnswerInApp).toBeNull();
    expect(onUseInApp).toEqual(expect.any(Function));
  });

  it('does not offer it where the installation keeps no chat files', () => {
    mockPlatformConfig = { uploads: { enabled: false } };
    expect(reuse().onUseAnswerInApp).toBeNull();
    mockPlatformConfig = null;
    expect(reuse().onUseAnswerInApp).toBeNull();
  });
});
