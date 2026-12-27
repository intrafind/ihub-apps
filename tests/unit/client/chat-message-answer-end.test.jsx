// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An answer keeps its markup and what the person opened in it in the moment it
 * is complete: the loading and the finished message render the same instance.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatMessage from '../../../client/src/features/chat/components/ChatMessage';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback, options) => {
      const text = typeof fallback === 'string' ? fallback : fallback?.defaultValue || key;
      const values = typeof fallback === 'object' ? fallback : options || {};
      return Object.entries(values).reduce(
        (out, [name, value]) => out.replace(`{{${name}}}`, value),
        text
      );
    },
    i18n: { language: 'en' }
  })
}));

jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: { featuresMap: {} } })
}));

jest.mock('../../../client/src/api', () => ({
  sendMessageFeedback: jest.fn(),
  answerInteraction: jest.fn()
}));

jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  __esModule: true,
  fetchIntegrationFileContent: jest.fn(),
  fetchIntegrationFileMetadata: jest.fn(() => Promise.resolve({}))
}));

jest.mock('../../../client/src/shared/components/CustomResponseRenderer', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/features/workflows/components/AppSelectionModal', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('../../../client/src/api/client', () => ({
  __esModule: true,
  apiClient: { get: jest.fn(), post: jest.fn() },
  default: { get: jest.fn(), post: jest.fn() }
}));

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildApiUrl: path => `/api/${path}`,
  buildAssetUrl: path => path,
  buildPath: path => path
}));

const message = {
  id: 'msg-1',
  role: 'assistant',
  content: 'See the [portal](https://canary.invalid/portal?d=x).'
};
const linkPolicy = { mode: 'confirm', verified: new Map() };
const answer = loading => (
  <ChatMessage
    message={{ ...message, loading }}
    outputFormat="markdown"
    linkPolicy={linkPolicy}
    appId="chat"
    chatId="chat-1"
    modelId="m"
  />
);
const portal = () => screen.getByRole('button', { name: 'portal, link not from a source' });

test('the link dialog stays open when the answer ends', () => {
  const { rerender } = render(answer(true));
  fireEvent.click(portal());
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();

  rerender(answer(false));
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
});

test('the links of the answer stay the same elements when it ends', () => {
  const { rerender } = render(answer(true));
  const before = portal();

  rerender(answer(false));
  expect(portal()).toBe(before);
});
