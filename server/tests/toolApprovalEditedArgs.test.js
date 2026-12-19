// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_EDITED_ARGS_CHARS,
  applyEditedArgs,
  editableArgKind
} from '../../shared/toolApproval.js';
import { parseApprovalResponse, withCallArguments } from '../services/chat/chatToolApproval.js';

/**
 * Arguments a person edits on the approval card: which values may change,
 * and that an edit can neither add, drop nor re-type an argument.
 */

test('text, numbers, switches and lists of text are editable; nested values are not', () => {
  assert.equal(editableArgKind('a'), 'text');
  assert.equal(editableArgKind(3), 'integer');
  assert.equal(editableArgKind(1.5), 'number');
  assert.equal(editableArgKind(false), 'boolean');
  assert.equal(editableArgKind(['bug', 'ui']), 'textList');
  assert.equal(editableArgKind([1, 2]), null);
  assert.equal(editableArgKind({ a: 1 }), null);
  assert.equal(editableArgKind(null), null);
});

test('an edit changes values of the same kind and reports which', () => {
  const shown = {
    owner: 'acme',
    title: 'Old',
    labels: ['bug'],
    issue_number: 4,
    draft: false,
    meta: { a: 1 }
  };
  const result = applyEditedArgs(shown, {
    ...shown,
    title: 'New',
    labels: [],
    issue_number: 5,
    draft: true
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.changed.sort(), ['draft', 'issue_number', 'labels', 'title']);
  assert.equal(result.args.title, 'New');
  assert.deepEqual(result.args.meta, { a: 1 });
});

test('an edit cannot add, drop or re-type an argument, nor change a nested one', () => {
  const shown = { title: 'Old', count: 2, meta: { a: 1 } };
  const refused = [
    { ...shown, extra: 'x' },
    { title: 'Old', count: 2 },
    { ...shown, count: 2.5 },
    { ...shown, count: '2' },
    { ...shown, title: 7 },
    { ...shown, meta: { a: 2 } },
    ['not', 'an', 'object'],
    null
  ];
  for (const edited of refused) {
    assert.equal(applyEditedArgs(shown, edited).ok, false, JSON.stringify(edited));
  }
  // Key order does not count as a change.
  assert.deepEqual(applyEditedArgs(shown, { meta: { a: 1 }, count: 2, title: 'Old' }).changed, []);
  assert.equal(
    applyEditedArgs({ body: '' }, { body: 'x'.repeat(MAX_EDITED_ARGS_CHARS + 1) }).ok,
    false
  );
});

test('the chat answer carries edited arguments only with an approval', () => {
  const base = { interactionId: 'i-1', decision: 'approve' };
  assert.deepEqual(parseApprovalResponse({ ...base, args: { a: 'b' } }).args, { a: 'b' });
  assert.equal(parseApprovalResponse({ ...base, decision: 'reject', args: { a: 'b' } }).args, null);
  assert.equal(parseApprovalResponse({ ...base, args: ['a'] }), null);
  assert.equal(parseApprovalResponse({ ...base, args: 'a' }), null);
  assert.equal(parseApprovalResponse(base).args, null);
});

test('the stored transcript shows the call with the arguments it ran with', () => {
  const transcript = [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'x', arguments: '{"a":1}' } },
        { id: 'c2', type: 'function', function: { name: 'y', arguments: '{"b":1}' } }
      ]
    },
    { role: 'tool', tool_call_id: 'c1', content: '{}' }
  ];
  const out = withCallArguments(transcript, 'c1', { a: 2 });
  assert.equal(out[0].tool_calls[0].function.arguments, '{"a":2}');
  assert.equal(out[0].tool_calls[1].function.arguments, '{"b":1}');
  assert.equal(transcript[0].tool_calls[0].function.arguments, '{"a":1}', 'not changed in place');
});
