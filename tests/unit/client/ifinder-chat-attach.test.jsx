// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Attach from iFinder in a chat (concept `ifinder-project-browser`, 11.2): the
 * chat destination of the iFinder browser, its wording, the "+" menu row, and
 * the hook that attaches documents and searches to the composer.
 */
import { act, renderHook, waitFor } from '@testing-library/react';

jest.mock('../../../client/src/api/endpoints/integrationFiles', () => ({
  fetchIntegrationFilesProbe: jest.fn(),
  fetchIntegrationFileMetadata: jest.fn(),
  fetchIntegrationFileContent: jest.fn()
}));
jest.mock('../../../client/src/api', () => ({
  uploadChatFile: jest.fn(),
  deleteChatFile: jest.fn()
}));
jest.mock('../../../client/src/features/upload/utils/cloudFileProcessing', () => ({
  processCloudFile: jest.fn()
}));
jest.mock('../../../client/src/features/upload/utils/fileProcessing', () => ({
  canonicalMimeType: type => type
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
// The menu's prompt and skill search loads the API client, which jest cannot load.
jest.mock('../../../client/src/features/prompts/hooks/usePromptSearchItems', () => ({
  __esModule: true,
  default: () => ({ prompts: [], skills: [] })
}));
let mockUser = { id: 'user-ada' };
jest.mock('../../../client/src/shared/contexts/authContextValue', () => ({
  useOptionalAuth: () => ({ user: mockUser })
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, opts) => {
      const options = typeof opts === 'string' ? {} : opts || {};
      const fallback = typeof opts === 'string' ? opts : options.defaultValue;
      return (fallback || key).replace('{{name}}', options.name ?? '');
    },
    i18n: { language: 'en' }
  })
}));

import { fetchIntegrationFilesProbe } from '../../../client/src/api/endpoints/integrationFiles';
import { uploadChatFile } from '../../../client/src/api';
import {
  CHAT_ATTACH_LIMIT,
  buildChatDestination
} from '../../../client/src/features/ifinder-browser/destinations/chatDestination';
import { wordedKey } from '../../../client/src/features/ifinder-browser/wording';
import { reasonOf } from '../../../client/src/features/ifinder-browser/review/outcome';
import { buildCommandMenuSections } from '../../../client/src/features/chat/components/command-menu/useCommandMenuItems';
import useIFinderChatAttach, {
  chatSearchOf,
  resetIFinderProbesForTests
} from '../../../client/src/features/chat/ifinder/useIFinderChatAttach';
import { attachedSearchLabel } from '../../../client/src/features/chat/components/AttachedSearchChips';
import en from '../../../shared/i18n/en.json';
import de from '../../../shared/i18n/de.json';

const IFINDER = { id: 'ifinder', definition: 'com.intrafind/ifinder', type: null, name: 'iFinder' };
const APP = { id: 'research', type: 'chat', integrations: { ifinder: {} } };
const MODEL = { id: 'gpt', supportsVision: false };

/** A rejection as the file API makes it: the axios error on `originalError`. */
const refusal = (status, code) =>
  Object.assign(new Error(code), { originalError: { response: { status, data: { code } } } });

describe('wording of a destination', () => {
  const i18n = { exists: key => key === 'ifinderBrowser.chat.selection.addNow' };

  test('a chat text stands in for the default where the language has one', () => {
    expect(wordedKey(i18n, 'chat', 'ifinderBrowser.selection.addNow')).toBe(
      'ifinderBrowser.chat.selection.addNow'
    );
    expect(wordedKey(i18n, 'chat', 'ifinderBrowser.results.preview')).toBe(
      'ifinderBrowser.results.preview'
    );
  });

  test('a project (no wording) and keys outside the browser are left as they are', () => {
    expect(wordedKey(i18n, null, 'ifinderBrowser.selection.addNow')).toBe(
      'ifinderBrowser.selection.addNow'
    );
    expect(wordedKey(i18n, 'chat', 'common.close')).toBe('common.close');
  });

  test('every chat text mirrors a default text, with the same placeholders, in both languages', () => {
    const flat = (node, prefix = '') =>
      Object.entries(node).flatMap(([key, value]) =>
        typeof value === 'object' ? flat(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]]
      );
    const lookup = (dictionary, key) => key.split('.').reduce((n, part) => n?.[part], dictionary);
    const placeholders = text => [...text.matchAll(/\{\{(\w+)/g)].map(m => m[1]).sort();
    for (const dictionary of [en, de]) {
      for (const [key, text] of flat(dictionary.ifinderBrowser.chat)) {
        const base = lookup(dictionary.ifinderBrowser, key);
        expect([key, typeof base]).toEqual([key, 'string']);
        // A chat text may drop a count it words without, never add one the browser does not pass.
        for (const name of placeholders(text)) expect(placeholders(base)).toContain(name);
      }
    }
    expect(flat(de.ifinderBrowser.chat).map(([key]) => key)).toEqual(
      flat(en.ifinderBrowser.chat).map(([key]) => key)
    );
  });
});

describe('buildChatDestination', () => {
  test('documents and searches, no project marks, at most 20 at once', async () => {
    const attachDocuments = jest.fn(async () => ({ added: ['a'] }));
    const attachSearch = jest.fn(async () => ({ fileId: 'f1' }));
    const destination = buildChatDestination({
      chatId: 'chat-1',
      appId: 'research',
      attachDocuments,
      attachSearch,
      existingDocumentIds: ['x']
    });
    expect(destination).toMatchObject({
      kind: 'chat',
      wording: 'chat',
      key: 'chat:research:chat-1',
      projectId: null,
      room: { used: 0, limit: CHAT_ATTACH_LIMIT, remaining: CHAT_ATTACH_LIMIT },
      modes: ['documents', 'search'],
      editing: null,
      searchRoom: Infinity,
      // A search narrows the chat's iFinder searches: the review asks for no best N.
      searchUse: 'scope',
      sharing: null
    });
    expect([...destination.existingDocumentIds]).toEqual(['x']);
    const signal = new AbortController().signal;
    await destination.add([{ documentId: 'a' }], { signal });
    expect(attachDocuments).toHaveBeenCalledWith([{ documentId: 'a' }], { signal });
    await expect(destination.saveSearch({ ref: { query: 'q' }, name: 'N' })).resolves.toEqual({
      kind: 'added',
      item: { fileId: 'f1' }
    });
    expect(attachSearch).toHaveBeenCalledWith({ ref: { query: 'q' }, name: 'N' });
  });

  test('without a search attach it offers documents only', () => {
    const destination = buildChatDestination({ attachDocuments: async () => ({}) });
    expect(destination.modes).toEqual(['documents']);
    expect(destination.saveSearch).toBeUndefined();
    expect(destination.key).toBe('chat:app:new');
  });

  test('needs attachDocuments', () => {
    expect(() => buildChatDestination({})).toThrow(TypeError);
  });

  test('a model that cannot take the file has a reason of its own', () => {
    expect(reasonOf('MODEL_CANNOT_TAKE')).toBe('MODEL');
  });
});

describe('the "+" menu', () => {
  const t = (key, fallback) => (typeof fallback === 'string' ? fallback : key);
  const rowsOf = attach =>
    buildCommandMenuSections({ t, attach }).find(section => section.id === 'attach')?.rows ?? [];

  test('offers "iFinder documents…" when the chat offers it', () => {
    const onIFinder = jest.fn();
    const row = rowsOf({ onIFinder }).find(entry => entry.id === 'attach-ifinder');
    expect(row).toMatchObject({ label: 'iFinder documents…', kind: 'action' });
    row.run();
    expect(onIFinder).toHaveBeenCalled();
  });

  test('leaves it out otherwise', () => {
    expect(rowsOf({ onIFinder: null }).some(entry => entry.id === 'attach-ifinder')).toBe(false);
  });
});

describe('useIFinderChatAttach', () => {
  let selected;
  const uploader = () => ({
    get selectedFile() {
      return selected;
    },
    createUploadConfig: jest.fn(() => ({ enabled: true })),
    setSelectedFile: jest.fn(next => {
      selected = typeof next === 'function' ? next(selected) : next;
    }),
    setAttachmentProcessing: jest.fn()
  });

  const renderAttach = (overrides = {}) => {
    const handler = uploader();
    const view = renderHook(props => useIFinderChatAttach(props), {
      initialProps: {
        app: APP,
        chatId: 'chat-1',
        currentModel: MODEL,
        fileUploadHandler: handler,
        serverFiles: { enabled: true },
        scopeIntegrations: [{ id: 'ifinder', current: 'standard' }],
        onAttachSearch: jest.fn(),
        ...overrides
      }
    });
    return { ...view, handler };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    resetIFinderProbesForTests();
    mockUser = { id: 'user-ada' };
    selected = null;
    fetchIntegrationFilesProbe.mockResolvedValue(IFINDER);
  });

  test('is offered in a chat app that binds iFinder, once iFinder hands documents to the user', async () => {
    const { result } = renderAttach();
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.destination.modes).toEqual(['documents', 'search']);
    expect(fetchIntegrationFilesProbe).toHaveBeenCalledWith({ integration: 'ifinder' });
  });

  test('is not offered to an anonymous user, nor in an app without the binding', async () => {
    mockUser = { id: 'anonymous' };
    const anonymous = renderAttach();
    expect(fetchIntegrationFilesProbe).not.toHaveBeenCalled();
    mockUser = { id: 'user-ada' };
    const plain = renderAttach({ app: { id: 'plain', type: 'chat' }, scopeIntegrations: [] });
    // The server does not list iFinder for the app (not configured, not bound, not granted):
    // no probe, so a chat without iFinder sends no request that answers 404.
    const unlisted = renderAttach({ scopeIntegrations: [{ id: 'iassistant' }] });
    const loading = renderAttach({ scopeIntegrations: undefined });
    expect(fetchIntegrationFilesProbe).not.toHaveBeenCalled();
    const unbound = renderAttach({ app: { ...APP, integrations: { jira: {} } } });
    await waitFor(() => expect(fetchIntegrationFilesProbe).toHaveBeenCalled());
    await act(async () => {});
    expect(anonymous.result.current.available).toBe(false);
    expect(unbound.result.current.available).toBe(false);
    expect(plain.result.current.available).toBe(false);
    expect(unlisted.result.current.available).toBe(false);
    expect(loading.result.current.available).toBe(false);
  });

  test('asks again in the next chat after a failed probe, and keeps an answer', async () => {
    fetchIntegrationFilesProbe.mockRejectedValueOnce(refusal(503, 'UPSTREAM_ERROR'));
    const first = renderAttach();
    await waitFor(() => expect(fetchIntegrationFilesProbe).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(first.result.current.available).toBe(false);
    first.unmount();

    const second = renderAttach();
    await waitFor(() => expect(second.result.current.available).toBe(true));
    expect(fetchIntegrationFilesProbe).toHaveBeenCalledTimes(2);
    second.unmount();

    const third = renderAttach();
    await waitFor(() => expect(third.result.current.available).toBe(true));
    expect(fetchIntegrationFilesProbe).toHaveBeenCalledTimes(2);
  });

  test('is not offered when iFinder does not hand documents to the user', async () => {
    fetchIntegrationFilesProbe.mockRejectedValue(refusal(403, 'INTEGRATION_NOT_GRANTED'));
    const { result } = renderAttach();
    await waitFor(() => expect(fetchIntegrationFilesProbe).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current.available).toBe(false);
    expect(result.current.destination).toBeNull();
  });

  test('offers a search also where the chat keeps no files on the server, and none without a chat to keep it', async () => {
    const { result } = renderAttach({ serverFiles: { enabled: false } });
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.destination.modes).toEqual(['documents', 'search']);

    resetIFinderProbesForTests();
    const without = renderAttach({ onAttachSearch: undefined });
    await waitFor(() => expect(without.result.current.available).toBe(true));
    expect(without.result.current.destination.modes).toEqual(['documents']);
  });

  test('attaches each document by reference and names the ones it could not attach', async () => {
    uploadChatFile
      // The route answers with the stored file itself (`201` + `Location`).
      .mockResolvedValueOnce({
        id: 'file-1',
        name: 'SLA A.pdf',
        mimeType: 'application/pdf',
        bytes: 10
      })
      .mockRejectedValueOnce(refusal(403, 'SOURCE_FORBIDDEN'));
    const { result, handler } = renderAttach();
    await waitFor(() => expect(result.current.available).toBe(true));

    let answer;
    await act(async () => {
      answer = await result.current.destination.add([
        { documentId: 'd1', profile: 'contracts', title: 'SLA A' },
        { documentId: 'd2', profile: 'contracts', title: 'SLA B' }
      ]);
    });

    expect(uploadChatFile).toHaveBeenNthCalledWith(
      1,
      'chat-1',
      {
        source: {
          kind: 'ifinder-document',
          ref: { documentId: 'd1', searchProfile: 'contracts' }
        }
      },
      { fields: { appId: 'research' } }
    );
    expect(answer).toEqual({
      items: [{ id: 'file-1', ref: { documentId: 'd1' } }],
      added: ['d1'],
      alreadyMember: [],
      skipped: [{ documentId: 'd2', code: 'FORBIDDEN' }]
    });
    // One file in the composer, marked with its document, so a second pick leaves it out.
    expect(selected).toMatchObject({
      fileId: 'file-1',
      fileName: 'SLA A.pdf',
      ifinderDocumentId: 'd1',
      integration: 'ifinder'
    });
    expect(handler.setAttachmentProcessing).toHaveBeenCalledWith('ifinder-browser', true);
    expect(handler.setAttachmentProcessing).toHaveBeenLastCalledWith('ifinder-browser', false);
  });

  test('keeps a search with the chat as its query, filters and profile, and uploads nothing', async () => {
    const onAttachSearch = jest.fn();
    const { result } = renderAttach({ onAttachSearch });
    await waitFor(() => expect(result.current.available).toBe(true));
    const filters = [{ facet: 'application.keyword', values: ['PDF'] }];
    const ref = {
      query: 'sla',
      searchProfile: 'contracts',
      filters,
      maxResults: 5,
      sort: 'relevance'
    };

    let saved;
    await act(async () => {
      saved = await result.current.destination.saveSearch({ ref, name: 'SLA contracts' });
    });

    expect(onAttachSearch).toHaveBeenCalledWith({
      name: 'SLA contracts',
      query: 'sla',
      searchProfile: 'contracts',
      filters
    });
    expect(saved).toEqual({
      kind: 'added',
      item: { id: 'chat-search', ref, name: 'SLA contracts' }
    });
    expect(uploadChatFile).not.toHaveBeenCalled();
    expect(selected).toBeNull();
  });

  test('a search without a profile takes the chat’s, and one without either is refused', () => {
    expect(chatSearchOf({ ref: { query: 'x', filters: [] } }, 'standard')).toEqual({
      query: 'x',
      searchProfile: 'standard'
    });
    expect(() => chatSearchOf({ ref: { query: 'x' } }, null)).toThrow();
  });

  test('a search keeps at most the 300 characters of a name the server takes', () => {
    const search = chatSearchOf({ ref: { query: 'x' }, name: ` ${'a'.repeat(320)} ` }, 'standard');
    expect(search.name).toBe('a'.repeat(300));
    expect(chatSearchOf({ ref: { query: 'x' }, name: '   ' }, 'standard')).not.toHaveProperty(
      'name'
    );
  });

  test('a chip names the search by its name, else its words, else its filters', () => {
    const t = (key, options) => `${key}${options?.count ? `:${options.count}` : ''}`;
    expect(attachedSearchLabel({ name: 'SLA', query: 'sla' }, t)).toBe('SLA');
    expect(attachedSearchLabel({ query: 'sla ' }, t)).toBe('sla');
    expect(attachedSearchLabel({ query: '*', filterCount: 2 }, t)).toBe(
      'ifinderBrowser.chatAttach.searchUnnamedFilters:2'
    );
    expect(attachedSearchLabel({ query: '' }, t)).toBe('ifinderBrowser.chatAttach.searchUnnamed');
  });
});
