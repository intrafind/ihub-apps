// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Content guardrails on tool calls (#4434 slice 2): the configuration of the
 * tool stages, which guardrails apply to which tool, the seam that checks
 * arguments and results, the masking of arguments for tools outside iHub
 * (owner decision 2026-12-21), and the wire masking of a marked result.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardrailSchema } from '../../validators/guardrailsConfigSchema.js';
import { compileGuardrail, resolveApplicable } from '../../services/guardrails/guardrailConfig.js';
import { maskToolArguments } from '../../services/guardrails/pseudonymizer.js';
import { toolGuardrailSeam } from '../../services/guardrails/toolGuardrailSeam.js';
import { createContentGuardrails } from '../../services/guardrails/contentGuardrails.js';
import {
  applyDigest,
  buildSummaryMessages,
  collectCalls,
  findToolBatches,
  MIN_CONDENSE_CHARS
} from '../../services/loop/findingsDigest.js';
import { pausedTurnTranscript } from '../../services/chat/chatToolApproval.js';
import { readResume } from '../../services/loop/loopResume.js';
import { boundedResult, checkpointMessage } from '../../services/chat/ChatCheckpointStore.js';
import { cutBeforeSecrets } from '../../services/guardrails/detectors/secrets.js';

const EMAIL = 'anna.schmidt@example.com';
const IBAN = 'DE89 3704 0044 0532 0130 00';

function guardrail(overrides = {}) {
  return {
    id: 'tools',
    name: { en: 'Tool data', de: 'Tool-Daten' },
    stages: ['toolArguments'],
    detectors: [{ type: 'builtin', patterns: ['email', 'iban'] }],
    action: 'block',
    message: { en: 'No personal data to tools.' },
    appliesTo: { platform: true },
    ...overrides
  };
}

const compiled = overrides => compileGuardrail(guardrailSchema.parse(guardrail(overrides)));

const CRM_MAIL = {
  id: 'crm__send_mail',
  _mcp: { serverId: 'crm', originalName: 'send_mail' },
  dataFlow: 'external'
};
const NOTES = { id: 'save_note', dataFlow: 'internal' };

function issuesOf(config) {
  const result = guardrailSchema.safeParse(config);
  return result.success ? [] : result.error.issues.map(issue => issue.message);
}

describe('configuration of the tool stages', () => {
  it('accepts the tool stages, tool patterns and restoreFor on a guardrail that masks', () => {
    assert.deepEqual(
      issuesOf(
        guardrail({
          stages: ['input', 'toolArguments', 'toolResult'],
          action: 'mask',
          restoreFor: ['mcp:crm:*'],
          appliesTo: { platform: true, tools: ['mcp:*:*', 'integration:**'] }
        })
      ),
      []
    );
  });

  it('refuses what does not fit', () => {
    assert.match(
      issuesOf(guardrail({ appliesTo: { platform: true, tools: ['crm:*'] } })).join(),
      /namespace/
    );
    // Requests are not checked per tool.
    assert.match(
      issuesOf(guardrail({ stages: ['input'], appliesTo: { tools: ['mcp:*:*'] } })).join(),
      /tools narrow only the tool stages/
    );
    assert.match(
      issuesOf(
        guardrail({ stages: ['input'], appliesTo: { platform: true, tools: ['mcp:**'] } })
      ).join(),
      /Tools narrow the tool stages/
    );
    assert.match(
      issuesOf(guardrail({ action: 'block', restoreFor: ['mcp:crm:*'] })).join(),
      /masks tool arguments/
    );
    assert.match(
      issuesOf(
        guardrail({ action: 'mask', stages: ['toolResult'], restoreFor: ['mcp:crm:*'] })
      ).join(),
      /masks tool arguments/
    );
    assert.match(
      issuesOf(guardrail({ action: 'mask', stages: ['output', 'toolArguments'] })).join(),
      /not answers|what is sent/
    );
    // A browser check on a guardrail without the stage input is left as it
    // is (an earlier form could save it): the browser never reads it.
    assert.deepEqual(issuesOf(guardrail({ action: 'observe', browser: { enabled: true } })), []);
    // A guardrail of tools only is a place of its own.
    assert.deepEqual(issuesOf(guardrail({ appliesTo: { tools: ['mcp:crm:*'] } })), []);
  });
});

describe('which guardrails apply to a tool call', () => {
  const everywhere = compiled({ id: 'everywhere' });
  const crmOnly = compiled({ id: 'crm-only', appliesTo: { tools: ['mcp:crm:*'] } });
  const crmForApp = compiled({
    id: 'crm-for-app',
    appliesTo: { apps: ['support'], tools: ['mcp:crm:*'] }
  });
  const guardrails = [everywhere, crmOnly, crmForApp];
  const ids = call =>
    resolveApplicable({ stage: 'toolArguments', guardrails, ...call }).map(g => g.id);

  it('tools narrow the call; a guardrail of tools only applies to their calls everywhere', () => {
    assert.deepEqual(ids({ toolId: 'mcp:crm:send_mail', appId: 'support' }), [
      'everywhere',
      'crm-only',
      'crm-for-app'
    ]);
    assert.deepEqual(ids({ toolId: 'mcp:crm:send_mail', appId: 'other' }), [
      'everywhere',
      'crm-only'
    ]);
    assert.deepEqual(ids({ toolId: 'tool:save_note', appId: 'support' }), ['everywhere']);
  });

  it('requests ignore the tool stages', () => {
    assert.deepEqual(resolveApplicable({ stage: 'input', guardrails }), []);
  });
});

describe('maskToolArguments', () => {
  const masking = [compiled({ action: 'mask' })];
  const deps = { secrets: () => [] };

  it('masks string leaves, nested values and keeps numbers that are no value', () => {
    const { args, map } = maskToolArguments(
      { to: EMAIL, cc: [EMAIL], body: `Pay to ${IBAN}`, count: 3, nested: { iban: IBAN } },
      masking,
      deps
    );
    assert.deepEqual(args, {
      to: "<pii type='email' id='1'/>",
      cc: ["<pii type='email' id='1'/>"],
      body: "Pay to <pii type='iban' id='1'/>",
      count: 3,
      nested: { iban: "<pii type='iban' id='1'/>" }
    });
    assert.equal(map.valueCount, 2);
  });

  it('does not give out a number a placeholder in the arguments holds already', () => {
    const { args } = maskToolArguments(
      { note: "See <pii type='email' id='1'/>", to: EMAIL },
      masking,
      deps
    );
    assert.deepEqual(args, {
      note: "See <pii type='email' id='1'/>",
      to: "<pii type='email' id='2'/>"
    });
  });

  it('leaves the arguments as they are and says so when two keys would become one', () => {
    // E-mail addresses are one value whatever their case.
    const original = { [EMAIL]: 1, [EMAIL.toUpperCase()]: 2 };
    const { args, map } = maskToolArguments(original, masking, deps);
    assert.equal(map.incomplete, 'limit');
    assert.equal(args, original);
  });
});

/** A seam over the given guardrails, checking on the event loop, recording to a list. */
function seamWith(guardrails) {
  const recorded = [];
  const seam = toolGuardrailSeam({
    resolve: (stage, call) => resolveApplicable({ stage, guardrails, ...call }),
    record: async ({ results, context }) => {
      recorded.push({ results, context });
      return results.length;
    },
    secrets: () => [],
    offThread: null
  });
  return { seam, recorded };
}

function context() {
  const notices = [];
  return {
    ctx: {
      runId: 'run-1',
      iteration: 2,
      model: { id: 'gpt-cloud' },
      refs: { appId: 'support', chatId: 'chat-1' },
      request: { language: 'de', user: { id: 'u1', groups: ['users'] } },
      reportGuardrailNotice: notice => notices.push(notice)
    },
    notices
  };
}

const info = (toolDef, args) => ({
  call: { id: 'call_1' },
  toolDef,
  toolId: toolDef.id,
  name: toolDef.id,
  args
});

describe('values JSON writes with escapes (#4434 review)', () => {
  it('checks them as they are, in arguments and results', async () => {
    const quoted = compiled({
      stages: ['toolArguments', 'toolResult'],
      detectors: [{ type: 'wordlist', label: 'company', words: ['ACME "West"'] }]
    });
    const { seam } = seamWith([quoted]);
    const { ctx } = context();
    const handled = await seam.preTool(ctx, info(CRM_MAIL, { company: 'ACME "West"' }));
    assert.equal(handled?.handled, true, 'a quoted word in the arguments is found');
    const result = { message: { content: JSON.stringify({ company: 'ACME "West"' }) } };
    await seam.filterResult(ctx, info(CRM_MAIL, {}), result);
    assert.ok(result.replaced || result.message.content.includes('GUARDRAIL'), 'and in the result');
  });
});

describe('the tool guardrail seam: arguments', () => {
  it('stops a call that a guardrail blocks: the tool does not run, the chat says why', async () => {
    const { seam, recorded } = seamWith([compiled()]);
    const { ctx, notices } = context();
    const call = info(CRM_MAIL, { to: EMAIL });
    // It never pauses the turn: calls that only read still run side by side.
    assert.equal(seam.mayTakeOver, undefined);
    const handled = await seam.preTool(ctx, call);
    assert.equal(handled.handled, true);
    const payload = JSON.parse(handled.message.content);
    assert.equal(payload.code, 'GUARDRAIL_BLOCKED');
    assert.match(payload.message, /No personal data to tools\./);
    assert.ok(!handled.message.content.includes(EMAIL));
    assert.equal(notices.length, 1);
    assert.deepEqual(
      { ...notices[0], guardrails: undefined },
      {
        step: 2,
        kind: 'toolBlocked',
        stage: 'toolArguments',
        callId: 'call_1',
        guardrailIds: ['tools'],
        guardrails: undefined,
        kinds: ['email'],
        message: 'No personal data to tools.'
      }
    );
    assert.deepEqual(notices[0].guardrails, [{ id: 'tools', name: 'Tool-Daten' }]);
    assert.equal(recorded[0].context.stage, 'toolArguments');
    assert.equal(recorded[0].context.toolId, 'mcp:crm:send_mail');
  });

  it('lets a call through that nothing was found in', async () => {
    const { seam, recorded } = seamWith([compiled()]);
    const { ctx, notices } = context();
    const call = info(CRM_MAIL, { to: 'support team' });
    assert.equal(await seam.preTool(ctx, call), null);
    assert.deepEqual(call.args, { to: 'support team' });
    assert.equal(notices.length, 0);
    assert.equal(recorded.length, 1);
  });

  it('gives a tool outside iHub placeholders, and says how many', async () => {
    const { seam } = seamWith([compiled({ action: 'mask' })]);
    const { ctx, notices } = context();
    const call = info(CRM_MAIL, { to: EMAIL, body: `IBAN ${IBAN}, again ${EMAIL}` });
    assert.equal(await seam.preTool(ctx, call), null);
    assert.deepEqual(call.args, {
      to: "<pii type='email' id='1'/>",
      body: "IBAN <pii type='iban' id='1'/>, again <pii type='email' id='1'/>"
    });
    assert.equal(call.argsMasked, true);
    assert.equal(notices[0].kind, 'masked');
    assert.equal(notices[0].stage, 'toolArguments');
    assert.deepEqual(notices[0].counts, { email: 1, iban: 1 });
  });

  it('stops a call when a finding spans keys and values, so masking cannot cover it', async () => {
    const { seam, recorded } = seamWith([
      compiled({
        action: 'mask',
        detectors: [{ type: 'regex', label: 'pair', pattern: 'acme","pin":"[0-9]{4}' }]
      })
    ]);
    const { ctx, notices } = context();
    const call = info(CRM_MAIL, { org: 'acme', pin: '1234' });
    const handled = await seam.preTool(ctx, call);
    assert.equal(handled?.handled, true, 'the tool does not run');
    assert.deepEqual(call.args, { org: 'acme', pin: '1234' });
    assert.equal(notices[0].kind, 'toolBlocked');
    assert.equal(recorded[0].results[0].action, 'block');
  });

  it('gives a tool inside iHub, and one that restoreFor names, the real values', async () => {
    const { seam, recorded } = seamWith([compiled({ action: 'mask', restoreFor: ['mcp:crm:*'] })]);
    const { ctx } = context();
    const internal = info(NOTES, { text: EMAIL });
    assert.equal(await seam.preTool(ctx, internal), null);
    assert.deepEqual(internal.args, { text: EMAIL });
    const named = info(CRM_MAIL, { to: EMAIL });
    assert.equal(await seam.preTool(ctx, named), null);
    assert.deepEqual(named.args, { to: EMAIL });
    assert.equal(named.argsMasked, undefined);
    assert.equal(recorded.length, 0, 'the guardrail does not apply to them');
  });

  it('a remote MCP tool without a stamp counts as outside iHub', async () => {
    const { seam } = seamWith([compiled({ action: 'mask' })]);
    const { ctx } = context();
    const { dataFlow: _dataFlow, ...unstamped } = CRM_MAIL;
    const call = info(unstamped, { to: EMAIL });
    await seam.preTool(ctx, call);
    assert.deepEqual(call.args, { to: "<pii type='email' id='1'/>" });
  });

  it('stops a call whose arguments cannot be masked whole', async () => {
    const { seam, recorded } = seamWith([compiled({ action: 'mask' })]);
    const { ctx, notices } = context();
    const call = info(CRM_MAIL, { [EMAIL]: 1, [EMAIL.toUpperCase()]: 2 });
    const handled = await seam.preTool(ctx, call);
    assert.equal(handled.handled, true);
    assert.equal(notices[0].kind, 'toolBlocked');
    assert.equal(recorded[0].results[0].action, 'block');
  });

  it('a warning acts as the guardrail says for unattended calls', async () => {
    const { seam } = seamWith([compiled({ action: 'warn', unattended: 'block' })]);
    const { ctx } = context();
    const handled = await seam.preTool(ctx, info(CRM_MAIL, { to: EMAIL }));
    assert.equal(handled.handled, true);
    const { seam: observing } = seamWith([compiled({ action: 'warn' })]);
    assert.equal(await observing.preTool(ctx, info(CRM_MAIL, { to: EMAIL })), null);
  });
});

describe('the tool guardrail seam: results', () => {
  const resultGuardrail = overrides => compiled({ stages: ['toolResult'], ...overrides });

  it('withholds a result that a guardrail blocks', async () => {
    const { seam, recorded } = seamWith([resultGuardrail()]);
    const { ctx, notices } = context();
    const call = info(CRM_MAIL, {});
    const result = { rawResult: { customer: { email: EMAIL } } };
    await seam.filterResult(ctx, call, result);
    assert.equal(result.replaced, true);
    assert.ok(!JSON.stringify(result.rawResult).includes(EMAIL));
    assert.equal(result.rawResult.code, 'GUARDRAIL_BLOCKED');
    assert.equal(notices[0].kind, 'toolWithheld');
    assert.equal(notices[0].stage, 'toolResult');
    assert.equal(recorded[0].context.stage, 'toolResult');
  });

  it('marks a result that a guardrail masks, and leaves it as the tool returned it', async () => {
    const { seam } = seamWith([resultGuardrail({ action: 'mask' })]);
    const { ctx, notices } = context();
    const call = info(NOTES, {});
    const result = { rawResult: `Customer ${EMAIL}` };
    await seam.filterResult(ctx, call, result);
    assert.equal(result.rawResult, `Customer ${EMAIL}`);
    assert.deepEqual(call.guardrailMask, ['tools']);
    assert.equal(notices.length, 0, 'LLMClient tells the chat when it sends placeholders');
  });

  it('checks results only of the tools it names', async () => {
    const { seam, recorded } = seamWith([resultGuardrail({ appliesTo: { tools: ['mcp:crm:*'] } })]);
    const { ctx } = context();
    const result = { rawResult: EMAIL };
    await seam.filterResult(ctx, info(NOTES, {}), result);
    assert.equal(result.replaced, undefined);
    assert.equal(recorded.length, 0);
  });
});

describe('a masked tool result on the wire', () => {
  it('is masked by the guardrail that marked it, and nothing else is', async () => {
    const marking = resultGuardrailCompiled();
    const content = createContentGuardrails({
      resolve: () => [],
      guardrails: () => [marking],
      secrets: () => [],
      record: async () => 0,
      offThread: null
    });
    const masking = await content.prepareMasking({
      model: { id: 'gpt-cloud' },
      messages: [
        { role: 'user', content: `My address is ${EMAIL}?` },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c1', function: { name: 'crm', arguments: '{}' } }]
        },
        {
          role: 'tool',
          tool_call_id: 'c1',
          content: `Customer IBAN ${IBAN}`,
          guardrailMask: ['result-mask']
        }
      ]
    });
    const [user, , tool] = masking.messages.filter(message => message.role !== 'system');
    assert.equal(tool.content, "Customer IBAN <pii type='iban' id='1'/>");
    assert.equal(user.content, `My address is ${EMAIL}?`, 'the user message is not in its stages');
    assert.equal(masking.notice.guardrailIds[0], 'result-mask');
    assert.equal(masking.restore, true);
  });

  it('masks a value JSON writes with escapes in a marked result', async () => {
    const content = createContentGuardrails({
      resolve: () => [],
      guardrails: () => [
        resultGuardrailCompiled({
          detectors: [{ type: 'wordlist', label: 'company', words: ['ACME "West"'] }]
        })
      ],
      secrets: () => [],
      record: async () => 0,
      offThread: null
    });
    const masking = await content.prepareMasking({
      model: { id: 'gpt-cloud' },
      messages: [
        {
          role: 'tool',
          content: JSON.stringify({ company: 'ACME "West"' }),
          guardrailMask: ['result-mask']
        }
      ]
    });
    const sent = masking.messages.find(message => message.role === 'tool').content;
    assert.ok(!sent.includes('West'), sent);
    assert.deepEqual(Object.keys(JSON.parse(sent)), ['company'], 'still JSON');
  });

  it('keeps a backslash secret out of the model-bound result, end to end', async () => {
    const secret = 'ab\\cd-secret-1234';
    const marking = resultGuardrailCompiled({ detectors: [{ type: 'secrets' }] });
    const seam = toolGuardrailSeam({
      resolve: (stage, call) => resolveApplicable({ stage, guardrails: [marking], ...call }),
      record: async ({ results }) => results.length,
      secrets: () => [secret],
      offThread: null
    });
    const toolText = JSON.stringify({ note: `x ${secret} y` });
    const result = { rawResult: toolText };
    const { ctx } = context();
    const call = info(CRM_MAIL, {});
    await seam.filterResult(ctx, call, result);
    assert.equal(result.rawResult, toolText, 'left as the tool returned it');
    const marked = call.guardrailMask;
    assert.deepEqual(marked, ['result-mask'], 'the secrets detector marks the escaped result');

    const content = createContentGuardrails({
      resolve: () => [],
      guardrails: () => [marking],
      secrets: () => [secret],
      record: async () => 0,
      offThread: null
    });
    const masking = await content.prepareMasking({
      model: { id: 'gpt-cloud' },
      messages: [{ role: 'tool', content: toolText, guardrailMask: marked }]
    });
    const sent = masking.messages.find(message => message.role === 'tool').content;
    assert.ok(!sent.includes(secret), sent);
    assert.ok(!sent.includes(JSON.stringify(secret).slice(1, -1)), sent);
    assert.ok(!sent.includes('secret-1234'), sent);
    assert.ok(JSON.parse(sent).note.startsWith('x '), 'still valid JSON');
  });

  it('finds and masks a value a tool spelled with escapes JSON.stringify never writes', async () => {
    const marking = resultGuardrailCompiled();
    const { seam } = seamWith([marking]);
    const toolText = '{"mail":"anna.schmidt\\u0040example\\u002ecom","site":"a\\/b"}';
    const call = info(CRM_MAIL, {});
    const { ctx } = context();
    await seam.filterResult(ctx, call, { rawResult: toolText });
    assert.deepEqual(call.guardrailMask, ['result-mask'], 'the check finds the escaped email');
    const content = createContentGuardrails({
      resolve: () => [],
      guardrails: () => [marking],
      secrets: () => [],
      record: async () => 0,
      offThread: null
    });
    const masking = await content.prepareMasking({
      model: { id: 'gpt-cloud' },
      messages: [{ role: 'tool', content: toolText, guardrailMask: call.guardrailMask }]
    });
    const sent = masking.messages.find(message => message.role === 'tool').content;
    assert.ok(!JSON.parse(sent).mail.includes('anna'), sent);
    assert.equal(JSON.parse(sent).site, 'a/b');
  });

  it('checks a backslash secret however deep a tool nests it', async () => {
    const secret = 'ab\\cd-secret-1234';
    const marking = resultGuardrailCompiled({ detectors: [{ type: 'secrets' }] });
    const seam = toolGuardrailSeam({
      resolve: (stage, call) => resolveApplicable({ stage, guardrails: [marking], ...call }),
      record: async ({ results }) => results.length,
      secrets: () => [secret],
      offThread: null
    });
    let nested = secret;
    for (let i = 0; i < 200; i += 1) nested = [nested];
    const call = info(CRM_MAIL, {});
    const { ctx } = context();
    await seam.filterResult(ctx, call, { rawResult: JSON.stringify(nested) });
    assert.deepEqual(call.guardrailMask, ['result-mask']);
  });

  it('masks an escaped value right beside letters in a marked result', async () => {
    const content = createContentGuardrails({
      resolve: () => [],
      guardrails: () => [
        resultGuardrailCompiled({
          detectors: [{ type: 'wordlist', label: 'key', words: ['k\\9x'], wholeWord: false }]
        })
      ],
      secrets: () => [],
      record: async () => 0,
      offThread: null
    });
    const masking = await content.prepareMasking({
      model: { id: 'gpt-cloud' },
      messages: [
        {
          role: 'tool',
          content: JSON.stringify({ note: 'idk\\9xz' }),
          guardrailMask: ['result-mask']
        }
      ]
    });
    const sent = masking.messages.find(message => message.role === 'tool').content;
    assert.ok(!sent.includes('9x'), sent);
    assert.ok(JSON.parse(sent).note.startsWith('id<pii '), sent);
  });

  it('refuses images only for a guardrail that reads their message', async () => {
    const content = createContentGuardrails({
      resolve: () => [],
      guardrails: () => [resultGuardrailCompiled({ nonText: 'block' })],
      secrets: () => [],
      record: async () => 0,
      offThread: null
    });
    // A person's photo in the chat: the tool-result guardrail does not read it.
    const masking = await content.prepareMasking({
      model: { id: 'gpt-cloud' },
      messages: [
        {
          role: 'user',
          content: 'What is this?',
          imageData: { base64: 'x', fileType: 'image/png' }
        },
        { role: 'tool', content: `IBAN ${IBAN}`, guardrailMask: ['result-mask'] }
      ]
    });
    assert.equal(
      masking.messages.find(message => message.role === 'tool').content,
      "IBAN <pii type='iban' id='1'/>"
    );
    // An image in the marked result is refused.
    await assert.rejects(
      content.prepareMasking({
        model: { id: 'gpt-cloud' },
        messages: [
          {
            role: 'tool',
            content: `IBAN ${IBAN}`,
            imageData: { base64: 'x', fileType: 'image/png' },
            guardrailMask: ['result-mask']
          }
        ]
      })
    );
  });

  it('is still masked when the guardrail now blocks, and sent as it is when it only observes', async () => {
    const withAction = action =>
      createContentGuardrails({
        resolve: () => [],
        guardrails: () => [resultGuardrailCompiled({ action })],
        secrets: () => [],
        record: async () => 0,
        offThread: null
      }).prepareMasking({
        model: { id: 'gpt-cloud' },
        messages: [{ role: 'tool', content: IBAN, guardrailMask: ['result-mask'] }]
      });
    const blocking = await withAction('block');
    assert.equal(
      blocking.messages.find(m => m.role === 'tool').content,
      "<pii type='iban' id='1'/>",
      'what it would withhold is not sent'
    );
    assert.equal(await withAction('observe'), null);
  });
});

function resultGuardrailCompiled(overrides = {}) {
  return compiled({
    id: 'result-mask',
    stages: ['toolResult'],
    action: 'mask',
    ...overrides
  });
}

describe('a masked tool result after the live transcript (#4434 review)', () => {
  it('masks a text made from a masked result, such as a condensed digest', async () => {
    const content = createContentGuardrails({
      resolve: () => [],
      guardrails: () => [resultGuardrailCompiled()],
      secrets: () => [],
      record: async () => 0,
      offThread: null
    });
    const masking = await content.prepareMasking({
      model: { id: 'gpt-cloud' },
      messages: [
        { role: 'user', content: `Notes: customer IBAN ${IBAN}`, guardrailMask: ['result-mask'] },
        { role: 'user', content: `Unmarked ${IBAN}` }
      ]
    });
    const [marked, unmarked] = masking.messages.filter(message => message.role !== 'system');
    assert.equal(marked.content, "Notes: customer IBAN <pii type='iban' id='1'/>");
    // A value found in a marked text is masked wherever it appears.
    assert.equal(unmarked.content, "Unmarked <pii type='iban' id='1'/>");
  });

  it('keeps the mark on the summary call, the digest and the archive', () => {
    const long = `Customer IBAN ${IBAN}. ${'x'.repeat(MIN_CONDENSE_CHARS)}`;
    const messages = [
      { role: 'user', content: 'Look the customer up' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'crm', arguments: '{}' } },
          { id: 'c2', type: 'function', function: { name: 'web', arguments: '{}' } }
        ]
      },
      {
        role: 'tool',
        tool_call_id: 'c1',
        name: 'crm',
        content: long,
        guardrailMask: ['result-mask']
      },
      { role: 'tool', tool_call_id: 'c2', name: 'web', content: long.replace(IBAN, 'none') }
    ];
    const calls = collectCalls(messages, findToolBatches(messages), { nextRef: 1 });
    assert.deepEqual(
      calls.map(call => call.guardrailMask),
      [['result-mask'], undefined]
    );
    const [, summaryInput] = buildSummaryMessages(calls, { chunkChars: 50_000 });
    assert.deepEqual(summaryInput.guardrailMask, ['result-mask']);
    const next = applyDigest(messages, calls, 'FACT r1: the IBAN', 1);
    // The digest goes into the last call's message, with every call's mark.
    assert.equal(next[2].guardrailMask, undefined);
    assert.deepEqual(next[3].guardrailMask, ['result-mask']);
  });

  it('keeps the mark when a chat turn pauses for an approval', () => {
    const start = { role: 'user', content: 'Mail the customer' };
    const transcript = pausedTurnTranscript(
      [
        start,
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'crm', arguments: '{}' } }]
        },
        { role: 'tool', tool_call_id: 'c1', content: IBAN, guardrailMask: ['result-mask'] },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c2', type: 'function', function: { name: 'mail', arguments: '{}' } }]
        }
      ],
      { startMessage: start, toolCallId: 'c2' }
    );
    assert.ok(transcript, 'the paused turn is kept');
    const tool = transcript.messages
      ? transcript.messages.find(message => message.role === 'tool')
      : transcript.find(message => message.role === 'tool');
    assert.deepEqual(tool.guardrailMask, ['result-mask']);
  });

  it('keeps the mark on a result handed back after a restart', () => {
    const { pendingCalls } = readResume({
      pendingCalls: [
        {
          call: { id: 'c1', function: { name: 'crm', arguments: '{}' } },
          disposition: 'result',
          result: IBAN,
          guardrailMask: ['result-mask']
        }
      ]
    });
    assert.deepEqual(pendingCalls[0].guardrailMask, ['result-mask']);
  });

  it('keeps the mark of a recalled result and of earlier digests of the chat', () => {
    const copy = JSON.parse(
      boundedResult(
        { name: 'crm', callId: 'c1', args: '{}', content: 'y'.repeat(5000), guardrailMask: ['m'] },
        'r1',
        'run-1',
        2000
      ).toString('utf8')
    );
    assert.deepEqual(copy.guardrailMask, ['m'], 'a cut copy keeps it too');
    assert.deepEqual(checkpointMessage('digest', ['m']).guardrailMask, ['m']);
    assert.equal(checkpointMessage('digest').guardrailMask, undefined);
  });

  it('adds to a mark a recalled result carries already', async () => {
    const { seam } = seamWith([resultGuardrailCompiled({ id: 'second' })]);
    const { ctx } = context();
    const call = { ...info(NOTES, {}), guardrailMask: ['first'] };
    await seam.filterResult(ctx, call, { rawResult: `IBAN ${IBAN}` });
    assert.deepEqual(call.guardrailMask, ['first', 'second']);
  });
});

describe('a cut never splits a secret (#4434 review)', () => {
  const secret = 'zq9X-secret-7Lk2-wP4r'; // gitleaks:allow (made up for the test)

  it('moves the cut to before a secret it would split, also in its JSON form', () => {
    const text = `start ${secret} end`;
    assert.equal(cutBeforeSecrets(text, 10, [secret]), 6);
    assert.equal(cutBeforeSecrets(text, 4, [secret]), 4, 'a cut before it stays');
    assert.equal(cutBeforeSecrets(text, 6 + secret.length, [secret]), 6 + secret.length);
    const slashed = 'ab\\cd-secret-1234';
    const json = JSON.stringify({ key: slashed });
    const at = json.indexOf('cd');
    assert.equal(cutBeforeSecrets(json, at, [slashed]), json.indexOf('ab'));
  });

  it('leaves no part of a secret in the summary input', () => {
    // The smallest share of a result is 4,000 characters: the secret starts before it.
    const content = `${'x'.repeat(3_990)} ${secret} ${'y'.repeat(60_000)}`;
    const calls = [{ ref: 'r1', name: 'crm', args: '{}', content }];
    const [, input] = buildSummaryMessages(calls, { chunkChars: 1, secrets: [secret] });
    assert.ok(input.content.includes('x'.repeat(3_990)), 'cut just before it');
    assert.ok(!input.content.includes(secret.slice(0, 4)), 'no first part of the secret');
  });
});
