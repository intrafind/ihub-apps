// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Masking with placeholders (#4434): numbers follow the first occurrence,
 * placeholders are never masked again, known values are masked everywhere,
 * and every way a model writes a placeholder back is restored.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_HOLD_BACK,
  PLACEHOLDER_HINT,
  PlaceholderMap,
  createUnmasker,
  maskMessages,
  placeholderKind,
  unmaskText,
  unmaskToolCalls
} from '../../services/guardrails/pseudonymizer.js';
import { compileGuardrail } from '../../services/guardrails/guardrailConfig.js';
import { prependProjectExcerpts } from '../../../shared/projectExcerpts.js';
import { formatPlaceholder as own } from '../../../shared/guardrails/placeholders.js';

const EMAIL = 'anna.schmidt@example.com';
const IBAN = 'DE89 3704 0044 0532 0130 00';

function maskGuardrail(overrides = {}) {
  return compileGuardrail({
    id: 'mask',
    name: { en: 'Mask' },
    stages: ['input'],
    detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }],
    action: 'mask',
    message: { en: 'Masked.' },
    appliesTo: { platform: true },
    ...overrides
  });
}

const deps = { secrets: () => [], runRegex: undefined };
const mask = (messages, guardrails = [maskGuardrail()]) => maskMessages(messages, guardrails, deps);

describe('maskMessages', () => {
  it('reads the project excerpts of a user message as system prompt', () => {
    const block = `<project-excerpts>\nWrite to ${EMAIL}\n</project-excerpts>`;
    const asked = `Is ${IBAN} right, or ${EMAIL}?`;
    const question = () => {
      const message = { role: 'user', content: asked };
      prependProjectExcerpts(message, block);
      return message;
    };
    const textWith = (message, scope) =>
      mask([message], [maskGuardrail({ scope })]).messages.at(-1).content;

    const left = textWith(question(), ['userMessage']);
    assert.ok(left.startsWith(`${block}\n\nIs `), 'no guardrail reads the system prompt');
    assert.ok(!left.slice(block.length).includes(EMAIL) && !left.includes(IBAN));

    const read = textWith(question(), ['systemPrompt', 'userMessage']);
    assert.ok(!read.includes(EMAIL) && !read.includes(IBAN));

    // Who types the tag stays the author of the text.
    const typed = textWith({ role: 'user', content: `${block}\n\n${asked}` }, ['userMessage']);
    assert.ok(!typed.includes(EMAIL));
    const parts = [
      { type: 'text', text: `${block}\n\nHi` },
      { type: 'text', text: block }
    ];
    const list = textWith({ ...question(), content: parts }, ['userMessage']);
    assert.ok(list[0].text.includes(EMAIL) && !list[1].text.includes(EMAIL));
  });

  it('numbers values by first occurrence and masks every message but the system prompt', () => {
    const { messages, map } = mask([
      { role: 'system', content: `Write to ${EMAIL} only.` },
      { role: 'user', content: `Mail ${EMAIL} and bob@example.org, IBAN ${IBAN}` },
      { role: 'assistant', content: `Done for ${EMAIL.toUpperCase()}.` },
      { role: 'user', content: 'and bob@example.org again' }
    ]);
    assert.equal(messages[0].content, `Write to ${EMAIL} only.\n\n${PLACEHOLDER_HINT}`);
    assert.equal(
      messages[1].content,
      "Mail <pii type='email' id='1'/> and <pii type='email' id='2'/>, IBAN <pii type='iban' id='1'/>"
    );
    assert.equal(messages[2].content, "Done for <pii type='email' id='1'/>.");
    assert.equal(messages[3].content, "and <pii type='email' id='2'/> again");
    assert.deepEqual(map.counts, { EMAIL: 2, IBAN: 1 });
  });

  it('masks the system prompt when a guardrail reads it, and adds the hint as a prompt when there is none', () => {
    const guardrail = maskGuardrail({ scope: ['systemPrompt', 'userMessage'] });
    const withSystem = mask([{ role: 'system', content: `Ask ${EMAIL}` }], [guardrail]);
    assert.ok(withSystem.messages[0].content.startsWith("Ask <pii type='email' id='1'/>"));
    const without = mask([{ role: 'user', content: EMAIL }]);
    assert.deepEqual(without.messages[0], { role: 'system', content: PLACEHOLDER_HINT });
  });

  it('leaves a request without findings as it is, with no hint', () => {
    const messages = [{ role: 'user', content: 'hello' }];
    const masked = mask(messages);
    assert.equal(masked.messages, messages);
    assert.equal(masked.map.size, 0);
  });

  it('skips a number the person already wrote, and never masks a placeholder', () => {
    const { messages } = mask([
      { role: 'user', content: `<pii type='email' id='1'/> is a label, ${EMAIL} a value` }
    ]);
    assert.equal(
      messages[1].content,
      "<pii type='email' id='1'/> is a label, <pii type='email' id='2'/> a value"
    );
  });

  it('masks known values inside tool arguments and keeps the JSON valid', () => {
    const { messages } = mask([
      { role: 'user', content: `to ${EMAIL}` },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c', function: { name: 'send', arguments: JSON.stringify({ to: `"${EMAIL}"\n` }) } }
        ]
      },
      { role: 'tool', tool_call_id: 'c', content: `sent to ${EMAIL}` }
    ]);
    const args = JSON.parse(messages[2].tool_calls[0].function.arguments);
    assert.equal(args.to, "\"<pii type='email' id='1'/>\"\n");
    assert.equal(messages[3].content, "sent to <pii type='email' id='1'/>");
  });

  it('leaves images and provider blocks as they are and counts the parts it cannot mask', () => {
    const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };
    const providerContent = { provider: 'anthropic', blocks: [{ type: 'text', text: EMAIL }] };
    const { messages, nonText } = mask([
      { role: 'user', content: [{ type: 'text', text: EMAIL }, image] },
      { role: 'assistant', content: 'ok', providerContent }
    ]);
    assert.deepEqual(messages[1].content, [
      { type: 'text', text: "<pii type='email' id='1'/>" },
      image
    ]);
    assert.equal(messages[2].providerContent, providerContent);
    assert.equal(nonText, 1);
  });

  it('masks a long list whole, past the per-detector limit', () => {
    const addresses = Array.from({ length: 150 }, (_, i) => `user${i}@example.com`);
    const { messages, map } = mask([{ role: 'user', content: addresses.join(', ') }]);
    assert.equal(map.counts.EMAIL, 150);
    assert.ok(!/@example\.com/.test(messages[1].content));
  });

  it('names a placeholder after the kind or the admin label', () => {
    assert.equal(placeholderKind({ kind: 'creditCard' }), 'CREDIT_CARD');
    assert.equal(placeholderKind({ kind: 'custom', label: 'customerId' }), 'CUSTOMER_ID');
    assert.equal(placeholderKind({ kind: 'word', label: 'project_names' }), 'PROJECT_NAMES');
  });
});

describe('masking completely or not at all', () => {
  const custom = (label, pattern) => ({ type: 'regex', label, pattern });

  it('masks overlapping findings as one span', () => {
    const guardrail = maskGuardrail({
      detectors: [custom('first', 'abcdef'), custom('second', 'defghi')]
    });
    const { messages } = mask([{ role: 'user', content: 'x abcdefghi y' }], [guardrail]);
    assert.equal(messages.at(-1).content, "x <pii type='first' id='1'/> y");
  });

  it('marks the masking incomplete when there are more values than one call holds', () => {
    const many = Array.from({ length: 2100 }, (_, i) => `p${i}@example.com`).join(' ');
    const { map } = mask([{ role: 'user', content: many }]);
    assert.equal(map.incomplete, 'limit');
  });

  it('marks it incomplete when a detector fails and the guardrail refuses on errors', () => {
    const failing = {
      secrets: () => [],
      runRegex: () => {
        throw new Error('timeout');
      }
    };
    const closed = maskGuardrail({ detectors: [custom('code', 'x+')], onError: 'closed' });
    const open = maskGuardrail({ detectors: [custom('code', 'x+')], onError: 'open' });
    assert.equal(
      maskMessages([{ role: 'user', content: 'xx' }], [closed], failing).map.incomplete,
      'error'
    );
    assert.equal(
      maskMessages([{ role: 'user', content: 'xx' }], [open], failing).map.incomplete,
      null
    );
  });

  it("masks changed arguments and text in Gemini's own parts, and no other provider's", () => {
    const turn = provider => ({
      role: 'assistant',
      content: `Writing to ${EMAIL}`,
      tool_calls: [{ id: 'c', function: { name: 'send', arguments: `{"to":"${EMAIL}"}` } }],
      providerContent: {
        provider,
        blocks: [
          { text: `Writing to ${EMAIL}`, thoughtSignature: 's' },
          { functionCall: { id: 'c', name: 'send', args: { to: EMAIL } } },
          { toolResponse: { id: 't' } }
        ]
      }
    });
    const { messages } = mask([turn('google')]);
    const { blocks } = messages.at(-1).providerContent;
    assert.ok(!JSON.stringify(messages).includes(EMAIL));
    assert.equal(blocks[1].functionCall.args.to, "<pii type='email' id='1'/>");
    assert.equal(blocks[0].thoughtSignature, 's');
    assert.deepEqual(blocks[2], { toolResponse: { id: 't' } });
    const other = turn('anthropic');
    assert.equal(mask([other]).messages.at(-1).providerContent, other.providerContent);
  });

  it("finds values that only Gemini's own parts still hold", () => {
    const shortened = {
      role: 'assistant',
      content: 'Done',
      tool_calls: [{ id: 'c', function: { name: 'send', arguments: '{"to":"[shortened]"}' } }],
      providerContent: {
        provider: 'google',
        blocks: [{ functionCall: { id: 'c', name: 'send', args: { to: EMAIL } } }]
      }
    };
    const { messages } = mask([shortened]);
    assert.ok(!JSON.stringify(messages).includes(EMAIL));
    const own = messages.at(-1).providerContent.blocks[0].functionCall;
    assert.equal(own.args.to, "<pii type='email' id='1'/>");
  });

  it('keeps what the other detectors found when one fails', () => {
    const failing = {
      secrets: () => [],
      runRegex: () => {
        throw new Error('timeout');
      }
    };
    const guardrail = maskGuardrail({
      detectors: [custom('code', 'x+'), { type: 'builtin', patterns: ['email'] }],
      onError: 'open'
    });
    const masked = maskMessages([{ role: 'user', content: `xx ${EMAIL}` }], [guardrail], failing);
    assert.equal(masked.map.incomplete, null);
    assert.equal(masked.messages.at(-1).content, "xx <pii type='email' id='1'/>");
  });

  it('detects values in the arguments of earlier tool calls', () => {
    const { messages } = mask([
      { role: 'user', content: 'send it' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'send', arguments: JSON.stringify({ to: EMAIL }) }
          }
        ]
      }
    ]);
    assert.deepEqual(JSON.parse(messages.at(-1).tool_calls[0].function.arguments), {
      to: "<pii type='email' id='1'/>"
    });
  });

  it('counts images and audio beside the text', () => {
    const { nonText } = mask([
      {
        role: 'user',
        content: EMAIL,
        imageData: [{ base64: 'A' }, { base64: 'B' }],
        audioData: { base64: 'C' }
      }
    ]);
    assert.equal(nonText, 3);
  });

  it('keeps values that differ by case apart, except e-mail addresses and IBANs', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'wordlist', label: 'acme', words: ['acme'] }]
    });
    const words = mask([{ role: 'user', content: 'acme and ACME' }], [guardrail]);
    assert.equal(
      words.messages.at(-1).content,
      "<pii type='acme' id='1'/> and <pii type='acme' id='2'/>"
    );
    assert.equal(
      unmaskText("<pii type='acme' id='2'/> <pii type='acme' id='1'/>", words.map),
      'ACME acme'
    );
    const emails = mask([{ role: 'user', content: `${EMAIL} ${EMAIL.toUpperCase()}` }]);
    assert.equal(
      emails.messages.at(-1).content,
      "<pii type='email' id='1'/> <pii type='email' id='1'/>"
    );
    const secretGuardrail = maskGuardrail({ detectors: [{ type: 'secrets' }] });
    const secrets = ['Sk-AbCdEfGhIjKlMnOpQr12', 'sk-abcdefghijklmnopqr12'];
    const masked = maskMessages(
      [{ role: 'user', content: `${secrets[0]} ${secrets[1]}` }],
      [secretGuardrail],
      { secrets: () => secrets }
    );
    assert.equal(masked.map.size, 2);
    assert.equal(
      unmaskText(masked.messages.at(-1).content, masked.map),
      `${secrets[0]} ${secrets[1]}`
    );
  });
});

describe('masking around placeholders and in tool arguments', () => {
  it('masks the rest of a finding that reaches into a placeholder', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label: 'ref', pattern: 'REF .+ \\d{6}' }]
    });
    const { messages } = mask(
      [{ role: 'user', content: "REF <pii type='email' id='1'/> 123456 end" }],
      [guardrail]
    );
    const text = messages.at(-1).content;
    assert.ok(!text.includes('123456'), text);
    assert.ok(text.includes("<pii type='email' id='1'/>"), text);
  });

  it('leaves a finding alone that lies wholly inside a placeholder', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label: 'mail', pattern: 'EMAIL' }]
    });
    const { messages, map } = mask(
      [{ role: 'user', content: "see <pii type='email' id='1'/>" }],
      [guardrail]
    );
    assert.equal(map.size, 0);
    assert.equal(messages.at(-1).content, "see <pii type='email' id='1'/>");
  });

  it('does not give out a number a tool argument already holds', () => {
    const { messages } = mask([
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'c',
            type: 'function',
            function: { name: 't', arguments: '{"to":"<pii type=\'email\' id=\'1\'/>"}' }
          }
        ]
      },
      { role: 'user', content: EMAIL }
    ]);
    assert.equal(messages.at(-1).content, "<pii type='email' id='2'/>");
  });

  it('masks keys and numbers of tool arguments and gives the tool the number back', () => {
    const guardrail = maskGuardrail({
      detectors: [
        { type: 'builtin', patterns: ['email'] },
        { type: 'regex', label: 'customerId', pattern: '\\b\\d{8}\\b' }
      ]
    });
    const args = JSON.stringify({ [EMAIL]: { role: 'admin' }, customer: 12345678, count: 3 });
    const { messages, map } = mask(
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c', type: 'function', function: { name: 't', arguments: args } }]
        }
      ],
      [guardrail]
    );
    const sent = messages.at(-1).tool_calls[0].function.arguments;
    assert.ok(!sent.includes(EMAIL), sent);
    assert.ok(!sent.includes('12345678'), sent);
    assert.deepEqual(JSON.parse(sent), {
      "<pii type='email' id='1'/>": { role: 'admin' },
      customer: "<pii type='customer_id' id='2'/>",
      count: 3
    });
    const [call] = unmaskToolCalls([{ id: 'd', function: { name: 't', arguments: sent } }], map);
    assert.deepEqual(JSON.parse(call.function.arguments), {
      [EMAIL]: { role: 'admin' },
      customer: 12345678,
      count: 3
    });
  });

  it('gives a number and a string with the same value their own placeholders', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label: 'customerId', pattern: '\\b\\d{8}\\b' }]
    });
    const args = JSON.stringify({ id: 12345678, label: '12345678' });
    const { messages, map } = mask(
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c', type: 'function', function: { name: 't', arguments: args } }]
        }
      ],
      [guardrail]
    );
    const sent = JSON.parse(messages.at(-1).tool_calls[0].function.arguments);
    assert.notEqual(sent.id, sent.label);
    const [call] = unmaskToolCalls(
      [{ id: 'd', function: { name: 't', arguments: JSON.stringify(sent) } }],
      map
    );
    assert.deepEqual(JSON.parse(call.function.arguments), { id: 12345678, label: '12345678' });
    assert.equal(map.counts.CUSTOMER_ID, 1);
  });

  it('masks a whole number when a detector matches part of it', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label: 'customerId', pattern: '1234' }]
    });
    const args = JSON.stringify({ id: 12345678 });
    const { messages, map } = mask(
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c', type: 'function', function: { name: 't', arguments: args } }]
        }
      ],
      [guardrail]
    );
    const sent = messages.at(-1).tool_calls[0].function.arguments;
    assert.ok(!sent.includes('5678'), sent);
    const [call] = unmaskToolCalls([{ id: 'd', function: { name: 't', arguments: sent } }], map);
    assert.deepEqual(JSON.parse(call.function.arguments), { id: 12345678 });
  });

  it('keeps a __proto__ key of tool arguments as a key', () => {
    const args = `{"__proto__":{"to":"${EMAIL}"},"id":1}`;
    const { messages } = mask([
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c', type: 'function', function: { name: 't', arguments: args } }]
      }
    ]);
    const sent = messages.at(-1).tool_calls[0].function.arguments;
    assert.equal(sent, '{"__proto__":{"to":"<pii type=\'email\' id=\'1\'/>"},"id":1}');
  });

  it('keeps the numbers of a restore-off answer over the next turn', () => {
    const turn2 = mask([
      { role: 'user', content: `mail ${EMAIL}` },
      { role: 'assistant', content: "I will write to <pii type='email' id='1'/>." },
      { role: 'user', content: 'Do it.' }
    ]);
    assert.equal(turn2.messages[1].content, "mail <pii type='email' id='1'/>");
    assert.equal(turn2.map.byToken.get('EMAIL_1'), EMAIL);
  });

  it('counts a masked number of a tool argument once', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label: 'customerId', pattern: '\\b\\d{8}\\b' }]
    });
    const { map } = mask(
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c', type: 'function', function: { name: 't', arguments: '{"id":12345678}' } }
          ]
        }
      ],
      [guardrail]
    );
    assert.equal(map.size, 2);
    assert.equal(map.valueCount, 1);
    assert.deepEqual(PlaceholderMap.fromJSON(map.toJSON()).valueCount, 1);
  });

  it('counts a number masked whole once, not its matched part too', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label: 'customerId', pattern: '1234' }]
    });
    const { map } = mask(
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c', type: 'function', function: { name: 't', arguments: '{"id":12345678}' } }
          ]
        }
      ],
      [guardrail]
    );
    assert.equal(map.valueCount, 1);
  });

  it('gives the tool a number however the model writes its placeholder', () => {
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label: 'customerId', pattern: '\\b\\d{8}\\b' }]
    });
    const { map } = mask(
      [
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c', type: 'function', function: { name: 't', arguments: '{"id":12345678}' } }
          ]
        }
      ],
      [guardrail]
    );
    const [token] = map.scalarTokens;
    for (const written of [
      own(token),
      own(token).replaceAll("'", '"'),
      ` ${own(token).replace('/>', ' />')} `,
      own(token).replace(/type='([^']+)'/, (_, kind) => `type='${kind.replaceAll('_', '\\_')}'`)
    ]) {
      const [call] = unmaskToolCalls(
        [{ id: 'd', function: { name: 't', arguments: JSON.stringify({ id: written }) } }],
        map
      );
      assert.deepEqual(JSON.parse(call.function.arguments), { id: 12345678 }, written);
    }
  });

  it('refuses to restore a tool call whose keys would become the same', () => {
    const { map } = mask([{ role: 'user', content: EMAIL }]);
    assert.throws(
      () =>
        unmaskToolCalls(
          [
            {
              id: 'd',
              function: { name: 't', arguments: `{"<pii type='email' id='1'/>":1,"${EMAIL}":2}` }
            }
          ],
          map
        ),
      { code: 'GUARDRAIL_UNMASK_FAILED' }
    );
  });

  it('reads the system prompt only with the guardrails whose scope names it', () => {
    const mail = maskGuardrail({
      id: 'mail',
      detectors: [{ type: 'builtin', patterns: ['email'] }],
      scope: ['userMessage']
    });
    const iban = maskGuardrail({
      id: 'iban',
      detectors: [{ type: 'builtin', patterns: ['iban'] }],
      scope: ['systemPrompt', 'userMessage']
    });
    const { messages } = mask(
      [
        { role: 'system', content: `Support: ${EMAIL}, IBAN ${IBAN}` },
        { role: 'user', content: 'Hello' }
      ],
      [mail, iban]
    );
    const system = messages.find(m => m.role === 'system').content;
    assert.ok(system.includes(EMAIL), system);
    assert.ok(!system.includes(IBAN), system);
  });

  it('refuses keys that would become the same rather than drop one', () => {
    const args = JSON.stringify({ [EMAIL]: 1, [EMAIL.toUpperCase()]: 2 });
    const { messages, map } = mask([
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'c', type: 'function', function: { name: 't', arguments: args } }]
      },
      { role: 'user', content: EMAIL }
    ]);
    assert.equal(map.incomplete, 'limit');
    const sent = messages.find(m => m.role === 'assistant').tool_calls[0].function.arguments;
    assert.doesNotThrow(() => JSON.parse(sent));
  });

  it('counts images and audio, not the file a document text came from', () => {
    const { nonText } = mask([
      { role: 'user', content: EMAIL, fileData: [{ content: 'text', name: 'a.pdf' }] }
    ]);
    assert.equal(nonText, 0);
  });
});

describe('unmasking', () => {
  const { map } = mask([{ role: 'user', content: `${EMAIL} ${IBAN}` }]);

  it('restores every written variant and leaves unknown placeholders', () => {
    const text =
      `<pii type='email' id='1'/> <pii type="Email" id="1" /> <pii id='1' type='email'></pii> ` +
      `&lt;pii type=&quot;email&quot; id=&quot;1&quot;/&gt; \\<pii type='email' id='1'/\\> ` +
      `%3Cpii%20type%3D%27email%27%20id%3D%271%27%2F%3E <pii type=email id=1> ` +
      `<pii type='iban' id='1'/> <pii type='phone' id='1'/> <pii type='email' id='7'/>`;
    assert.equal(
      unmaskText(text, map),
      `${EMAIL} ${EMAIL} ${EMAIL} ${EMAIL} ${EMAIL} ${EMAIL} ${EMAIL} ${IBAN} <pii type='phone' id='1'/> <pii type='email' id='7'/>`
    );
    // The old bracket form is not a placeholder any more.
    assert.equal(unmaskText('[EMAIL_1] and EMAIL_1 stay', map), '[EMAIL_1] and EMAIL_1 stay');
    // A closing tag released after its placeholder was restored is dropped.
    assert.equal(unmaskText('</pii> done', map), ' done');
  });

  it('restores kinds with digits and long labels, also when streamed in pieces', () => {
    const label = 'customerAccountNumberOfTheBank2';
    const guardrail = maskGuardrail({
      detectors: [{ type: 'regex', label, pattern: 'K-\\d{4}' }]
    });
    const masked = mask([{ role: 'user', content: 'Konto K-1234' }], [guardrail]);
    const token = masked.messages.at(-1).content.match(/<pii [^>]+\/>/)[0];
    assert.equal(unmaskText(`see ${token}`, masked.map), 'see K-1234');
    const unmasker = createUnmasker(masked.map);
    const encoded = encodeURIComponent(token).replaceAll("'", '%27');
    let out = '';
    for (const piece of ['x ', encoded.slice(0, 20), encoded.slice(20), ' y'])
      out += unmasker.push(piece);
    out += unmasker.flush();
    assert.equal(out, 'x K-1234 y');
    // The longest form: HTML entities, every underscore escaped, a closing
    // tag after it, split before its last character.
    const escaped =
      token
        .replace(/type='([^']+)'/, (_, kind) => `type='${kind.replaceAll('_', '\\_')}'`)
        .replaceAll("'", '&quot;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;') + ' &lt;/pii&gt;';
    assert.ok(escaped.length <= MAX_HOLD_BACK, escaped);
    const streamed = createUnmasker(masked.map);
    let again = streamed.push(`a ${escaped.slice(0, -1)}`);
    again += streamed.push(`${escaped.slice(-1)} b`);
    again += streamed.flush();
    assert.equal(again, 'a K-1234 b');
    const digits = maskGuardrail({
      detectors: [{ type: 'regex', label: 'account2', pattern: 'K-\\d{4}' }]
    });
    const second = mask([{ role: 'user', content: 'K-9999' }], [digits]);
    assert.equal(second.messages.at(-1).content, "<pii type='account2' id='1'/>");
    assert.equal(unmaskText("<pii type='account2' id='1'/>", second.map), 'K-9999');
  });

  it('restores placeholders split across chunks and holds back little', () => {
    const unmasker = createUnmasker(map);
    let out = '';
    let longestHeld = 0;
    let fed = '';
    for (const piece of [
      'Write to <p',
      "ii type='email' i",
      "d='1'/> today, IBAN %3",
      'Cpii%20type%3D%27iban%27%20id%3D%271%27%2F%3E. ',
      'x'.repeat(80)
    ]) {
      fed += piece;
      out += unmasker.push(piece);
      longestHeld = Math.max(longestHeld, unmaskText(fed, map).length - out.length);
    }
    out += unmasker.flush();
    assert.equal(out, `Write to ${EMAIL} today, IBAN ${IBAN}. ${'x'.repeat(80)}`);
    assert.ok(longestHeld <= MAX_HOLD_BACK + EMAIL.length, `held ${longestHeld}`);
  });

  it('releases text right away when no placeholder can be open', () => {
    const unmasker = createUnmasker(map);
    assert.equal(unmasker.push('Hello, world. '), 'Hello, world. ');
  });

  it('restores tool arguments with quotes and newlines as valid JSON', () => {
    const [call] = unmaskToolCalls(
      [
        {
          id: 'c',
          function: {
            name: 'send',
            arguments: '{"to":"<pii type=\'email\' id=\'1\'/>","note":"a \\"b\\"\\n"}'
          }
        }
      ],
      map
    );
    assert.deepEqual(JSON.parse(call.function.arguments), { to: EMAIL, note: 'a "b"\n' });
  });
});
