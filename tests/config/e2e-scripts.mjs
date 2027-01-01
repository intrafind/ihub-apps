// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The named scripts of the model stub (`e2e-llm-stub.mjs`): a user message that
 * contains `e2e-script:<name>` is answered from the script `<name>`.
 *
 * A script is a list of turns. The stub answers with the turn at the index
 * "number of assistant messages in the request": turn 0 answers a request with no
 * assistant message yet, turn 1 the request that follows it, and so on. No counter
 * is kept, so two chats that run the same script at the same time do not disturb
 * each other, and a server that repeats a request gets the same answer again.
 *
 * A turn is an object, or a function `(body) => turn` that reads the request:
 *
 * - `content`: the text of the answer.
 * - `toolCalls`: `[{ name, args }]`, the tools the model calls in this turn. A turn
 *   with tool calls is followed by the next turn once the server sends the results;
 *   a turn without ends the answer, and the next turn is reached only when the user
 *   sends the marker again in the same chat.
 * - `slowMs`: send the text one word every `slowMs` milliseconds.
 * - `hangKey`: hold the answer until `POST /__release/<hangKey>` on the stub.
 *
 * A request past the last turn is answered with `E2E script <name>: no turn <n>`,
 * which a spec sees in the chat.
 *
 * To add a script: add an entry here and name the spec that uses it.
 */

/** A turn that answers with text. */
export const say = (content, extra = {}) => ({ content, ...extra });

/** A turn that calls tools: `callTools({ name: 'read_url', args: { url } })`. */
export const callTools = (...toolCalls) => ({ toolCalls });

/** The chat the last `search_chats` or `read_chat` call of a request returned: `{ chatId, link }`. */
function earlierChatOf(body) {
  const results = (body?.messages || []).filter(message => message.role === 'tool');
  const text = JSON.stringify(results).replaceAll('\\', '');
  const link = /\/agents\/agt_[a-f0-9]{32}\/chats\/([\w%.~-]+)/.exec(text);
  return link ? { link: link[0], chatId: decodeURIComponent(link[1]) } : null;
}

/** The text of the last user message of a request body. */
function lastUserText(body) {
  const users = (body?.messages || []).filter(message => message.role === 'user');
  const content = users.at(-1)?.content;
  if (typeof content === 'string') return content;
  return Array.isArray(content)
    ? content.map(part => (typeof part === 'string' ? part : part?.text || '')).join(' ')
    : '';
}

/**
 * A plan's step that calls the diagram tool once and then answers, held until
 * the release of `hangKey` when there is one. The request also carries the
 * earlier steps, so the turn is read from it and not from its place in the list.
 */
function planStepDraw(extra) {
  const turn = body =>
    body.messages.at(-1)?.role === 'tool'
      ? say('The flow is drawn: order placed, payment, shipping, delivered.', extra)
      : callTools({ name: 'e2e-diagrams__draw_flow' });
  return Array.from({ length: 6 }, () => turn);
}

/**
 * The first turn of `hold-then-call`, read from the user message
 * `e2e-script:hold-then-call hold=<key> tool=<name> args=<json>`: one call of the
 * tool `<name>` with the JSON object `<json>` (to the end of the message), sent only
 * after `POST /__release/<key>`. A message it cannot read gets a text that says so.
 *
 * @param {Object} body - The chat request
 * @returns {Object} A turn
 */
export function holdThenCall(body) {
  return callFrom(lastUserText(body), 'hold-then-call', { hold: true });
}

/**
 * The call of a `hold=<key> tool=<name> args=<json>` message, held until the
 * release of `<key>` when `hold` is set; a message it cannot read gets a text
 * that says so.
 *
 * @param {string} text - The user message with the marker
 * @param {string} name - The script, for the text of a message it cannot read
 * @param {{hold: boolean}} options
 * @returns {Object} A turn
 */
function callFrom(text, name, { hold: held }) {
  const hold = /\bhold=([\w-]+)/.exec(text)?.[1];
  const tool = /\btool=([\w-]+)/.exec(text)?.[1];
  const at = text.indexOf(' args=');
  let args = null;
  try {
    args = at === -1 ? {} : JSON.parse(text.slice(at + ' args='.length).trim());
  } catch {
    args = null;
  }
  if (!hold || !tool || !args || typeof args !== 'object' || Array.isArray(args)) {
    return say(`E2E script ${name}: needs hold=<key> tool=<name> args=<json>`);
  }
  return { ...callTools({ name: tool, args }), ...(held ? { hangKey: hold } : {}) };
}

/** The text of the user message that named the script `name`, or ''. */
function scriptMessageText(body, name) {
  const marker = `e2e-script:${name}`;
  const users = (body?.messages || []).filter(message => message.role === 'user');
  for (let i = users.length - 1; i >= 0; i--) {
    const content = users[i].content;
    const text =
      typeof content === 'string'
        ? content
        : (Array.isArray(content) ? content : [])
            .map(part => (typeof part === 'string' ? part : part?.text || ''))
            .join(' ');
    if (text.includes(marker)) return text;
  }
  return '';
}

/**
 * The second turn of `steer-two-steps`: the same call again, at once, read from
 * the message that named the script (the last user message is now the one the
 * person sent into the running answer).
 *
 * @param {Object} body - The chat request
 * @returns {Object} A turn
 */
export function callAgain(body) {
  return callFrom(scriptMessageText(body, 'steer-two-steps'), 'steer-two-steps', {
    hold: false
  });
}

/**
 * The scripts that go on past a message the person sent into the running answer
 * (a user message that starts with `[steer]`): such a request is answered from
 * the script the user message before it named, by the same turn count. Every
 * other script answers such a request with the default reply, which shows the
 * message as the model got it.
 */
export const SCRIPTS_THROUGH_STEERS = new Set(['steer-two-steps']);

/**
 * The second plan of `agent-plan`. The text before the first plan is a stored
 * answer of its own, so the request after "Request changes" holds two assistant
 * messages: this is the turn at 1 and at 2.
 */
const CHANGED_PLAN = say('I mark the waiting tickets in a step of their own.\n\n', {
  toolCalls: [
    {
      name: 'plan_set',
      args: {
        doneCriteria: [
          'Every open ticket of the week is in the summary',
          'The tickets that wait for us are marked'
        ],
        steps: [
          {
            id: 'read',
            title: 'Read the open tickets of this week',
            kind: 'agent',
            instructions: 'List the open support tickets of this week with customer and state.'
          },
          {
            id: 'waiting',
            title: 'Mark the tickets that wait for us',
            kind: 'agent',
            instructions: 'Name the tickets that have waited longest for an answer from us.',
            uses: ['read']
          },
          {
            id: 'write',
            title: 'Write the summary by customer',
            kind: 'agent',
            instructions: 'Group the tickets by customer and mark the ones that wait for us.',
            uses: ['read', 'waiting']
          }
        ]
      }
    }
  ]
});

/** @type {Record<string, Array<Object|Function>>} */
export const E2E_SCRIPTS = {
  // The smallest script, for the stub's own test and as a pattern: send the marker
  // twice in one chat to see both turns.
  'two-step': [say('E2E script two-step: step 1'), say('E2E script two-step: step 2')],
  // A tool call that comes only when the spec releases it, so the page can be busy
  // with something else when the call (an approval, a question) arrives.
  // tests/e2e-agents/focus-policy.spec.js.
  'hold-then-call': [holdThenCall, say('E2E script hold-then-call: done')],
  // A held tool call at step 1, the same call again at step 2, then the answer: a
  // message sent while step 1 is held is read at step 2, between the two calls.
  // It goes on past that message (SCRIPTS_THROUGH_STEERS). tests/e2e-agents/steer.spec.js.
  'steer-two-steps': [holdThenCall, callAgain, say('E2E script steer-two-steps: done')],
  // The answer hands one task to a sub-agent, which asks the person a question in
  // the chat and reports once it is answered. The task names the sub-agent's own
  // script, so the stub answers the sub-agent's requests from it.
  // tests/e2e-agents/delegate-ask.spec.js.
  'delegate-ask': [
    callTools({
      name: 'delegate',
      args: {
        task: 'e2e-script:delegate-ask-child Find the open claims of the year the user names, and report them.'
      }
    }),
    say('E2E script delegate-ask: done')
  ],
  // tests/walkthrough/sub-agents-switch.walkthrough.js: a task too short for a
  // sub-agent, so the call starts none and its row says why.
  'delegate-short': [
    callTools({ name: 'delegate', args: { task: 'Find the policy.' } }),
    say('E2E script delegate-short: done')
  ],
  // tests/e2e-agents/delegate.spec.js: two sub-agents in one step that both report.
  'delegate-two': [
    callTools(
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 travel policy and report its hotel limits.'
        }
      },
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 meal allowances and report them per country.'
        }
      }
    ),
    say('E2E script delegate-two: done')
  ],
  // tests/walkthrough/background-sub-agents.walkthrough.js: the answer lets a
  // sub-agent go on in the background and ends; the sub-agent writes its report
  // slowly (about 12 s), and the report wakes the chat. The turns past 1 answer
  // the woken turn, however many assistant messages the chat holds by then.
  'delegate-background': [
    callTools({
      name: 'delegate',
      args: {
        task: 'e2e-script:delegate-background-child Read every supplier contract of 2025 and report which ones end this year.',
        background: true
      }
    }),
    say('A sub-agent reads the supplier contracts in the background. Its report comes back here.'),
    say(
      'The sub-agent is done: three supplier contracts end this year. The report is in this chat.'
    ),
    say(
      'The sub-agent is done: three supplier contracts end this year. The report is in this chat.'
    ),
    say(
      'The sub-agent is done: three supplier contracts end this year. The report is in this chat.'
    )
  ],
  // tests/walkthrough/sub-agents-admin-runs.walkthrough.js: a sub-agent that goes on
  // in the background and hangs at the model stub until somebody stops it.
  'delegate-background-hold': [
    callTools({
      name: 'delegate',
      args: {
        task: 'e2e-hang:delegate-background-hold Read every supplier contract of 2025 and report which ones end this year.',
        background: true
      }
    }),
    say('A sub-agent reads the supplier contracts in the background. Its report comes back here.')
  ],
  'delegate-background-child': [
    say(
      [
        '## Findings',
        'Three supplier contracts end this year: Acme Office in March, Nordlicht Energy in June and',
        'Stadtwerke IT in November.',
        '## Evidence',
        'The contracts folder, 2025.',
        '## Open questions',
        'None.',
        '## Not done',
        'Nothing.'
      ].join('\n\n'),
      { slowMs: 300 }
    )
  ],
  'delegate-two-child': [
    say(
      [
        '## Findings',
        'The limit is 150 EUR a night.',
        '## Evidence',
        'The travel policy, section 4.',
        '## Open questions',
        '- Which countries count as high-cost?',
        '## Not done',
        'Nothing.'
      ].join('\n\n')
    )
  ],
  // tests/e2e-agents/delegate.spec.js: two sub-agents that hang at the model
  // stub until the person stops the answer.
  'delegate-two-hold': [
    callTools(
      {
        name: 'delegate',
        args: {
          task: 'e2e-hang:delegate-two-hold Find the 2025 travel policy and report its hotel limits.'
        }
      },
      {
        name: 'delegate',
        args: {
          task: 'e2e-hang:delegate-two-hold Find the 2025 meal allowances and report them per country.'
        }
      }
    ),
    say('E2E script delegate-two-hold: done')
  ],
  // tests/walkthrough/sub-agents-many.walkthrough.js: seven tasks in one step.
  // Five sub-agents report, one fails at its model, and one task is too short
  // for a sub-agent, so that call starts none.
  'delegate-seven': [
    callTools(
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 travel policy and report its hotel limits.'
        }
      },
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 travel policy and report its meal allowances per country.'
        }
      },
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 travel policy and report its rules for rental cars.'
        }
      },
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 travel policy and report its rules for train tickets.'
        }
      },
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 travel policy and report its rules for flights.'
        }
      },
      {
        name: 'delegate',
        args: { task: 'e2e-fail Find the 2025 travel policy and report its rules for taxis.' }
      },
      { name: 'delegate', args: { task: 'Find the policy.' } }
    ),
    say('E2E script delegate-seven: done')
  ],
  // tests/e2e-agents/delegate.spec.js: one sub-agent whose model call fails
  // (`e2e-fail` in its task) next to one that reports.
  'delegate-fail': [
    callTools(
      {
        name: 'delegate',
        args: {
          task: 'e2e-fail Find the 2025 travel policy and report its hotel limits.'
        }
      },
      {
        name: 'delegate',
        args: {
          task: 'e2e-script:delegate-two-child Find the 2025 meal allowances and report them per country.'
        }
      }
    ),
    say('E2E script delegate-fail: done')
  ],
  // tests/e2e-agents/followup.spec.js: the answer schedules a follow-up a few
  // seconds ahead (the spec's overlay allows it), and the chat is woken by it.
  // The woken request has two assistant messages (the stored answer, and the
  // call that brings the follow-up in), so turn 2 answers it.
  'followup-soon': [
    () =>
      callTools({
        name: 'schedule_followup',
        args: {
          at: new Date(Date.now() + 3_000).toISOString(),
          prompt: 'e2e-followup-prompt: look again whether the ticket was closed.'
        }
      }),
    say('E2E script followup-soon: scheduled'),
    say('E2E script followup-soon: woken')
  ],
  // tests/walkthrough/follow-ups.walkthrough.js: the answer schedules a
  // follow-up for tomorrow morning, which the journey shows and cancels.
  'followup-later': [
    callTools({
      name: 'schedule_followup',
      args: {
        at: 'tomorrow 09:00',
        prompt: 'Check whether ticket IT-4711 was closed and tell the user what changed.',
        cancelOn: ['user_message']
      }
    }),
    say('I will look at ticket IT-4711 again tomorrow at 9:00.')
  ],
  // tests/walkthrough/composer-work-strip.walkthrough.js: one answer lets a
  // sub-agent go on in the background (it hangs at the model stub until it is
  // stopped) and schedules a follow-up for tomorrow.
  'background-and-followup': [
    callTools(
      {
        name: 'delegate',
        args: {
          task: 'e2e-hang:background-and-followup Read every supplier contract of 2025 and report which ones end this year.',
          background: true
        }
      },
      {
        name: 'schedule_followup',
        args: {
          at: 'tomorrow 09:00',
          prompt: 'Check whether ticket IT-4711 was closed and tell the user what changed.',
          cancelOn: ['user_message']
        }
      }
    ),
    say('A sub-agent reads the supplier contracts, and I look at ticket IT-4711 again tomorrow.')
  ],
  // tests/walkthrough/agent-todo-list.walkthrough.js: an agent keeps a to-do
  // list for a task of three steps and updates it as it works.
  'agent-todo': [
    say('I split this into three steps and start with the open tickets.\n\n', {
      toolCalls: [
        {
          name: 'todo_write',
          args: {
            items: [
              { text: 'Read the open tickets of this week', status: 'in_progress' },
              { text: 'Group them by customer', status: 'pending' },
              { text: 'Write the summary', status: 'pending' }
            ]
          }
        }
      ]
    }),
    say('I read 12 tickets from 4 customers. Next I write the summary.\n\n', {
      toolCalls: [
        {
          name: 'todo_write',
          args: {
            items: [
              { text: 'Read the open tickets of this week', status: 'done' },
              { text: 'Group them by customer', status: 'done' },
              { text: 'Write the summary', status: 'in_progress' }
            ]
          }
        }
      ]
    }),
    say('12 tickets are open this week. Contoso has 5, two of them wait for us.')
  ],
  // tests/walkthrough/agent-earlier-chats.walkthrough.js: an agent finds an
  // earlier chat, reads it and cites it with the link the tool returned.
  'agent-earlier-chat': [
    callTools({ name: 'search_chats', args: { query: 'Contoso budget' } }),
    body => callTools({ name: 'read_chat', args: { id: earlierChatOf(body)?.chatId } }),
    body => say(`The budget for Contoso is 40,000 euros [1](${earlierChatOf(body)?.link}).`)
  ],
  // tests/walkthrough/agent-plan.walkthrough.js: an agent in planned mode
  // writes its plan, which waits for the owner's approval. Asked for changes,
  // it writes a second one.
  'agent-plan': [
    say('I have what I need and write the plan.\n\n', {
      toolCalls: [
        {
          name: 'plan_set',
          args: {
            doneCriteria: [
              'Every open ticket of the week is in the summary',
              'The tickets that wait for us are marked'
            ],
            steps: [
              {
                id: 'read',
                title: 'Read the open tickets of this week',
                kind: 'agent',
                instructions: 'List the open support tickets of this week with customer and state.'
              },
              {
                id: 'write',
                title: 'Write the summary by customer',
                kind: 'agent',
                instructions: 'Group the tickets by customer and mark the ones that wait for us.',
                uses: ['read']
              }
            ]
          }
        }
      ]
    }),
    CHANGED_PLAN,
    CHANGED_PLAN
  ],
  // tests/walkthrough/agent-plan-activity.walkthrough.js: the agent looks into
  // earlier chats, then runs a plan whose steps use a connected system.
  'agent-plan-activity': [
    callTools({ name: 'search_chats', args: { query: 'order process' } }),
    say('I write the plan.\n\n', {
      toolCalls: [
        {
          name: 'plan_set',
          args: {
            doneCriteria: ['The order process is drawn and described'],
            steps: [
              {
                id: 'today',
                title: 'Draw the order process of today',
                kind: 'agent',
                instructions: 'Draw the order process as it is. e2e-script:plan-step-draw',
                tools: ['e2e-diagrams:draw_flow']
              },
              {
                id: 'next',
                title: 'Draw the new order process',
                kind: 'agent',
                instructions: 'Draw the order process as planned. e2e-script:plan-step-draw-held',
                tools: ['e2e-diagrams:draw_flow'],
                uses: ['today']
              },
              {
                id: 'write',
                title: 'Describe what changes',
                kind: 'agent',
                instructions: 'Say what changes for the customer.',
                uses: ['today', 'next']
              }
            ]
          }
        }
      ]
    })
  ],
  'plan-step-draw': planStepDraw({}),
  'plan-step-draw-held': planStepDraw({ hangKey: 'plan-step-draw' }),
  // tests/walkthrough/agent-plan-loop.walkthrough.js: a plan with a question, a
  // branch on its answer and a loop over the list an earlier step returns.
  'agent-plan-loop': [
    say('I write the plan.\n\n', {
      toolCalls: [
        {
          name: 'plan_set',
          args: {
            doneCriteria: [
              'Every customer with an open ticket has a reply draft',
              'The summary names how many drafts were written'
            ],
            steps: [
              {
                id: 'customers',
                title: 'List the customers with open tickets',
                kind: 'agent',
                instructions: 'List the customers that have an open support ticket this week.'
              },
              {
                id: 'tone',
                title: 'Ask whether to write formally',
                kind: 'ask',
                question: 'Should the drafts be formal?',
                answer: 'confirm'
              },
              {
                id: 'which',
                title: 'Formal or friendly',
                kind: 'branch',
                when: { step: 'tone', equals: true },
                ifTrue: ['formal'],
                ifFalse: ['friendly']
              },
              {
                id: 'formal',
                title: 'Draft a formal reply to each customer',
                kind: 'loop',
                over: 'customers',
                steps: [
                  {
                    id: 'formal-draft',
                    title: 'Draft the formal reply',
                    kind: 'agent',
                    instructions: 'Write a formal reply to this customer about their ticket.',
                    uses: ['item']
                  }
                ]
              },
              {
                id: 'friendly',
                title: 'Draft a friendly reply to each customer',
                kind: 'loop',
                over: 'customers',
                steps: [
                  {
                    id: 'friendly-draft',
                    title: 'Draft the friendly reply',
                    kind: 'agent',
                    instructions:
                      'Write a short, friendly reply to this customer about their ticket.',
                    uses: ['item']
                  }
                ]
              },
              {
                id: 'summary',
                title: 'Sum up the drafts',
                kind: 'agent',
                instructions: 'Say how many drafts were written and for whom.',
                uses: ['customers']
              }
            ]
          }
        }
      ]
    })
  ],
  // A call that needs approval and has text, a list, a switch and a nested value:
  // the approval card lists them and lets the person edit them.
  // tests/walkthrough/approval-edit.walkthrough.js.
  'approval-edit': [
    callTools({
      name: 'schedule_task',
      args: {
        name: 'Weekly ticket digest',
        instructions:
          'List the support tickets that changed since {{last_successful_run_at}}.\nGroup them by customer and mark the ones waiting for us.',
        schedule: { type: 'weekly', time: '09:00', days: ['mon'] },
        memory: true
      }
    }),
    say('E2E script approval-edit: done')
  ],
  // An Agent step of a run that another system started creates a ticket.
  // tests/walkthrough/workflow-agent-approval.walkthrough.js.
  'ticket-from-report': [
    callTools({
      name: 'walkthrough-tickets__create_ticket',
      args: {
        title: 'Printer on the 3rd floor does not print',
        priority: 'high',
        description: 'Reported by Kim Berger. The display shows "Paper jam", but there is no paper.'
      }
    }),
    say('Ticket SUP-1042 is created: Printer on the 3rd floor does not print.')
  ],
  // tests/walkthrough/sub-agent-asks-options.walkthrough.js: a sub-agent asks
  // a question with twelve options, which the card offers as a list to search.
  // tests/walkthrough/sub-agents-full-house.walkthrough.js: ten sub-agents
  // in one answer. One fails, one task is too short to start, three ask a
  // question and five go on in the background (they hang at the stub).
  'delegate-ten': [
    // The background ones in a step of their own: they return at once, and an
    // answer that has read content from outside starts none in the background.
    callTools(
      ...['supplier', 'rental', 'insurance', 'service', 'licence'].map(kind => ({
        name: 'delegate',
        args: {
          task: `e2e-hang:delegate-ten-${kind} Read every ${kind} contract of 2025 and report which ones end this year.`,
          background: true
        }
      }))
    ),
    callTools(
      {
        name: 'delegate',
        args: { task: 'e2e-fail Find the 2025 travel policy and report its rules for taxis.' }
      },
      { name: 'delegate', args: { task: 'Find the policy.' } },
      ...['hotel limits', 'meal allowances', 'rules for rental cars'].map(topic => ({
        name: 'delegate',
        args: {
          task: `e2e-script:delegate-ask-child Find the open claims about ${topic} of the year the user names, and report them.`
        }
      }))
    ),
    say('E2E script delegate-ten: done')
  ],
  'delegate-ask-options': [
    callTools({
      name: 'delegate',
      args: {
        task: 'e2e-script:delegate-ask-options-child Find the meal allowance of the country the user names, and report it.'
      }
    }),
    say('E2E script delegate-ask-options: done')
  ],
  'delegate-ask-options-child': [
    callTools({
      name: 'ask_user',
      args: {
        question: 'Which country?',
        input_type: 'select',
        options: [
          'Austria',
          'Belgium',
          'Denmark',
          'Finland',
          'France',
          'Germany',
          'Italy',
          'Netherlands',
          'Norway',
          'Poland',
          'Spain',
          'Sweden'
        ].map(label => ({ label, value: label.toLowerCase() }))
      }
    }),
    say(
      [
        '## Findings',
        'The meal allowance is 40 EUR a day.',
        '## Evidence',
        'The country the user named.',
        '## Open questions',
        'None.',
        '## Not done',
        'Nothing.'
      ].join('\n')
    )
  ],
  'delegate-ask-child': [
    callTools({
      name: 'ask_user',
      args: { question: 'Which year should I look at?', input_type: 'text' }
    }),
    say(
      [
        '## Findings',
        'Two claims are open.',
        '## Evidence',
        'The year the user named.',
        '## Open questions',
        'None.',
        '## Not done',
        'Nothing.'
      ].join('\n\n')
    )
  ]
};
