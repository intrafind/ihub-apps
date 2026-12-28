// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A structured Start input: "Insert a value" offers the fields of its example.
 */
import { valueChoicesFor } from '../../../client/src/features/workflows/editor/steps/stepValues';

const workflowWith = example => ({
  schemaVersion: 2,
  steps: [
    { id: 'start', kind: 'start', inputs: { event: { type: 'data', example } } },
    { id: 'answer', kind: 'agent-step', instructions: 'x' }
  ]
});
const offered = example => JSON.stringify(valueChoicesFor(workflowWith(example), 'answer'));

describe('a structured Start input', () => {
  it('offers the fields of its example', () => {
    const choices = offered('{"action":"opened","issue":{"title":"Broken"},"labels":["bug"]}');
    expect(choices).toContain('event.action');
    expect(choices).toContain('event.issue.title');
    expect(choices).toContain('event.labels');
  });

  it('offers the input alone without a valid example', () => {
    for (const example of [undefined, '{"a":', '7']) {
      const choices = offered(example);
      expect(choices).toContain('event');
      expect(choices).not.toContain('event.');
    }
  });
});
