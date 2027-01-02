// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import useWorkflowConversation from '../../../client/src/features/workflows/editor/steps/useWorkflowConversation';
import { createStepWorkflowStarter } from '../../../client/src/features/workflows/editor/steps/stepListModel';

/**
 * Whether a save stores what the conversation built (`usedChat`), which the editors send with it
 * as `builtBy` for the usage numbers (`ihub.workflow.saves`).
 */

const answer = {
  reply: 'Here it is.',
  name: 'Notes',
  steps: [{ kind: 'assistant', title: 'Sum up', task: 'Sum it up.' }]
};

const useEditor = () => {
  const [workflow, setWorkflow] = useState(createStepWorkflowStarter);
  return useWorkflowConversation({
    workflow,
    onChange: setWorkflow,
    draft: async () => answer,
    language: 'en'
  });
};

const ask = result =>
  act(async () => {
    await result.current.send([{ role: 'user', text: 'Sum up my notes' }]);
  });

describe('useWorkflowConversation: usedChat', () => {
  test('is on once an answer changed the workflow, also after a change by hand', async () => {
    const { result } = renderHook(useEditor);
    expect(result.current.usedChat).toBe(false);
    await ask(result);
    expect(result.current.usedChat).toBe(true);
    act(() => result.current.changeByHand(createStepWorkflowStarter()));
    expect(result.current.usedChat).toBe(true);
  });

  test('is off again after Undo, Discard and a save', async () => {
    const { result } = renderHook(useEditor);
    for (const end of ['undo', 'reset', 'chatSaved']) {
      await ask(result);
      expect(result.current.usedChat).toBe(true);
      act(() => result.current[end]());
      expect(result.current.usedChat).toBe(false);
      act(() => result.current.changeByHand(createStepWorkflowStarter()));
    }
  });
});

test('gives every request a key of its own, also after the one before was taken', () => {
  const { result } = renderHook(useEditor);
  const keys = [1, 2].map(() => {
    act(() => result.current.ask('The test stopped.'));
    const { key } = result.current.request;
    act(() => result.current.requestTaken());
    return key;
  });
  expect(new Set(keys).size).toBe(2);
});
