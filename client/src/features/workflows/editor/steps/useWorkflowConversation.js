// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { unfinishedSteps } from './draftSettings';
import { applyWorkflowDraft } from './simpleSteps';

/** The steps an answer added or changed, as the step list marks them; null for none. */
function marksOf(added, changed) {
  if (!added.length && !changed.length) return null;
  return Object.fromEntries([
    ...changed.map(id => [id, 'changed']),
    ...added.map(id => [id, 'added'])
  ]);
}

/**
 * What an editor page keeps for its `WorkflowConversation`: sends the messages
 * with the workflow as it stands, applies the answer to the workflow as the
 * person has it by then, marks what changed, and takes the last answer back.
 *
 * @param {Object} params
 * @param {Object|null} params.workflow - The workflow as the page holds it now, unsaved changes included.
 * @param {(workflow: Object) => void} params.onChange - Takes the changed workflow, unsaved.
 * @param {(request: {messages: Object[], workflow: Object, language: string}) => Promise<Object>}
 *   params.draft - Asks the server for a draft.
 * @param {string} params.language
 * @param {boolean} [params.keepHandWiring=false] - See {@link applyWorkflowDraft}.
 * @param {boolean} [params.keepLanguages=false] - See {@link applyWorkflowDraft}.
 * @param {Object[]|null} [params.tools=null] - The tools of the editor's catalog, for the inputs an
 *   action needs.
 * @returns {{send: Function, changeByHand: Function, undo: Function, canUndo: boolean,
 *   marks: Object|null, drafting: boolean, setDrafting: Function, reset: Function,
 *   usedChat: boolean, chatSaved: Function, request: {key: number, text: string}|null,
 *   ask: (text: string) => void, requestTaken: () => void}}
 *   `changeByHand` replaces the page's own `onChange` for every change a person makes;
 *   `reset` is for Discard: an answer still on its way then changes nothing. `usedChat`: an
 *   answer changed what the next save stores; `chatSaved` is called after that save. `ask` has the
 *   conversation send a text for the person (`request`), such as a failed test.
 */
export default function useWorkflowConversation({
  workflow,
  onChange,
  draft,
  language,
  keepHandWiring = false,
  keepLanguages = false,
  tools = null
}) {
  // The steps the conversation added or changed, marked until the next change by hand.
  const [marks, setMarks] = useState(null);
  // The workflow before the conversation's last change, for Undo; null when there is none.
  const [beforeAnswer, setBeforeAnswer] = useState(null);
  // Whether an answer is in the unsaved changes, for the usage numbers of a save. An answer
  // that Undo takes back leaves what was there before it.
  const [usedChat, setUsedChat] = useState(false);
  const usedChatRef = useRef(false);
  const usedChatBeforeRef = useRef(false);
  const noteUsedChat = useCallback(used => {
    usedChatRef.current = used;
    setUsedChat(used);
  }, []);
  // A message waits for its answer: saving waits too, so it saves what the person sees.
  const [drafting, setDrafting] = useState(false);
  // A text another part of the page has the conversation send, until it took it.
  const [request, setRequest] = useState(null);
  const requestCountRef = useRef(0);
  const ask = useCallback(text => {
    requestCountRef.current += 1;
    setRequest({ key: requestCountRef.current, text });
  }, []);
  const requestTaken = useCallback(() => setRequest(null), []);
  // The workflow as it is now, for an answer that comes after the person changed it.
  const workflowRef = useRef(workflow);
  useEffect(() => {
    workflowRef.current = workflow;
  }, [workflow]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Counts Discards: an answer that comes after one changes nothing.
  const generationRef = useRef(0);
  // The steps the pending answer was asked about. A step removed by hand meanwhile leaves the
  // list, so a new step that gets its id is one the answer never saw.
  const sentStepsRef = useRef(null);

  const send = useCallback(
    async messages => {
      const generation = generationRef.current;
      const sent = workflowRef.current;
      sentStepsRef.current = sent.steps || [];
      let answer;
      try {
        answer = await draft({ messages, workflow: sent, language });
      } catch (error) {
        if (generation === generationRef.current) sentStepsRef.current = null;
        throw error;
      }
      if (!mountedRef.current || generation !== generationRef.current) {
        return { reply: answer.reply };
      }
      const sentSteps = sentStepsRef.current || [];
      sentStepsRef.current = null;
      const before = workflowRef.current;
      const result = applyWorkflowDraft(before, answer, language, sentSteps, {
        keepHandWiring,
        keepLanguages
      });
      const { added, changed, removed, missed } = result;
      if (result.workflow !== before) {
        setBeforeAnswer(before);
        usedChatBeforeRef.current = usedChatRef.current;
        noteUsedChat(true);
        onChange(result.workflow);
      }
      setMarks(marksOf(added, changed));
      return {
        reply: answer.reply,
        added: added.length,
        changed: changed.length,
        removed,
        leftOut: answer.leftOut || [],
        unfinished: unfinishedSteps(result.workflow, [...added, ...changed], tools, missed)
      };
    },
    [draft, language, onChange, keepHandWiring, keepLanguages, noteUsedChat, tools]
  );

  const changeByHand = useCallback(
    next => {
      // A change by hand ends what Undo could take back.
      setBeforeAnswer(null);
      setMarks(null);
      if (sentStepsRef.current) {
        const present = new Set((next?.steps || []).map(step => step.id));
        sentStepsRef.current = sentStepsRef.current.filter(step => present.has(step.id));
      }
      onChange(next);
    },
    [onChange]
  );

  const undo = useCallback(() => {
    if (!beforeAnswer) return;
    onChange(beforeAnswer);
    noteUsedChat(usedChatBeforeRef.current);
    setBeforeAnswer(null);
    setMarks(null);
  }, [beforeAnswer, onChange, noteUsedChat]);

  const reset = useCallback(() => {
    generationRef.current += 1;
    sentStepsRef.current = null;
    setMarks(null);
    setBeforeAnswer(null);
    noteUsedChat(false);
    setDrafting(false);
    setRequest(null);
  }, [noteUsedChat]);

  const chatSaved = useCallback(() => {
    usedChatBeforeRef.current = false;
    noteUsedChat(false);
  }, [noteUsedChat]);

  return {
    send,
    changeByHand,
    undo,
    canUndo: beforeAnswer !== null,
    marks,
    drafting,
    setDrafting,
    reset,
    usedChat,
    chatSaved,
    request,
    ask,
    requestTaken
  };
}
