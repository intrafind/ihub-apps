import { storedChatPath } from '../../../client/src/features/agents/utils/chatPath.js';

describe('storedChatPath', () => {
  test('opens a chat of an agent under the agent', () => {
    const agent = 'agt_0123456789abcdef0123456789abcdef';
    expect(storedChatPath(agent, 'chat-1')).toBe(`/agents/${agent}/chats/chat-1`);
  });

  test('opens any other chat under its app', () => {
    expect(storedChatPath('acme', 'chat-1')).toBe('/apps/acme/c/chat-1');
  });
});
