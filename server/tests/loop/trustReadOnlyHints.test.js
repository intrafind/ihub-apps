// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Trusting an MCP server's read-only hints for the approval gate (#4178).
 *
 * With `approval.trustReadOnlyHints` on an installation, a tool the server
 * annotates `readOnlyHint: true` counts as a read under `writes`
 * (`sideEffectSource: 'annotation-trusted'`). It loosens nothing else: not
 * `always`, not an action's mode, not `newOrChanged`, not the platform
 * default or the app, not an admin's side effect, and it never makes the tool
 * a trusted read for parallel execution.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isTrustedReadOnly,
  logTrustedReadOnlyPass,
  passedOnTrustedReadOnlyHint,
  resolveToolApproval,
  stampToolApproval,
  trustsReadOnlyHints
} from '../../utils/toolApproval.js';
import { needsApproval } from '../../../shared/toolApproval.js';
import { installedApprovalSchema } from '../../validators/integrationsConfigSchema.js';
import { testNeedsConfirmation } from '../../services/integrations/actionDetail.js';
import { requestViewToolCall } from '../../services/mcp/mcpViewToolApproval.js';
import { approvalSeam } from '../../services/loop/seams/approvalSeam.js';

const mcpTool = (annotations, name = 'ui_get') => ({
  id: `github__${name}`,
  _mcp: { serverId: 'github', originalName: name, ...(annotations ? { annotations } : {}) },
  _integration: { instanceId: 'github', action: name }
});
const READ = { readOnlyHint: true };
const installation = (approval, extra = {}) => ({ id: 'github', approval, ...extra });
const resolve = (tool, inst, { app = null, platform = {} } = {}) =>
  resolveToolApproval(tool, app, platform, { installation: inst });

test('off by default: an annotated read still asks under writes', () => {
  const policy = resolve(mcpTool(READ), installation({ default: 'writes' }));
  assert.equal(policy.sideEffectSource, 'annotation');
  assert.equal(needsApproval(policy), true);
  assert.equal(trustsReadOnlyHints(installation({ default: 'writes' })), false);
  // Only `true` turns it on.
  const truthy = resolve(mcpTool(READ), installation({ default: 'writes', trustReadOnlyHints: 1 }));
  assert.equal(truthy.sideEffectSource, 'annotation');
});

test('on: an annotated read does not ask under writes', () => {
  const policy = resolve(
    mcpTool(READ),
    installation({ default: 'writes', trustReadOnlyHints: true })
  );
  assert.equal(policy.sideEffect, 'read');
  assert.equal(policy.sideEffectSource, 'annotation-trusted');
  assert.equal(policy.approval, 'writes');
  assert.equal(needsApproval(policy), false);
  assert.equal(passedOnTrustedReadOnlyHint(policy), true);
  // Also when `writes` comes from the platform default for external tools.
  const fromPlatform = resolve(mcpTool(READ), installation({ trustReadOnlyHints: true }), {
    platform: { toolApproval: { defaults: { external: 'writes' } } }
  });
  assert.equal(fromPlatform.approvalSource, 'platform:external');
  assert.equal(needsApproval(fromPlatform), false);
});

test('on: anything that is not a read-only hint still asks', () => {
  const inst = installation({ default: 'writes', trustReadOnlyHints: true });
  for (const annotations of [
    { readOnlyHint: false },
    { destructiveHint: true },
    { destructiveHint: false },
    null
  ]) {
    const policy = resolve(mcpTool(annotations), inst);
    assert.notEqual(policy.sideEffectSource, 'annotation-trusted', JSON.stringify(annotations));
    assert.equal(needsApproval(policy), true, JSON.stringify(annotations));
  }
});

test('on: always, an action mode, the platform default and the app still ask', () => {
  const trust = { trustReadOnlyHints: true };
  assert.equal(
    needsApproval(resolve(mcpTool(READ), installation({ default: 'always', ...trust }))),
    true
  );
  const action = resolve(
    mcpTool(READ),
    installation({ default: 'writes', actions: { ui_get: 'always' }, ...trust })
  );
  assert.deepEqual([action.approval, action.approvalSource], ['always', 'action']);
  assert.equal(needsApproval(action), true);
  const platform = resolve(mcpTool(READ), installation({ default: 'writes', ...trust }), {
    platform: { toolApproval: { defaults: { external: 'always' } } }
  });
  assert.equal(needsApproval(platform), true);
  const app = resolve(mcpTool(READ), installation({ default: 'writes', ...trust }), {
    app: { id: 'a', toolApproval: { default: 'always' } }
  });
  assert.deepEqual([app.approval, app.approvalSource], ['always', 'app']);
  assert.equal(needsApproval(app), true);
});

test('on: a new or changed action still asks until reviewed', () => {
  const tool = mcpTool(READ);
  tool._integration.fingerprint = `sha256:${'a'.repeat(64)}`;
  const inst = installation(
    { default: 'writes', trustReadOnlyHints: true },
    { actions: { fingerprints: { other: `sha256:${'b'.repeat(64)}` } } }
  );
  const policy = resolve(tool, inst);
  assert.deepEqual([policy.approval, policy.approvalSource], ['always', 'newOrChanged']);
  assert.equal(needsApproval(policy), true);
});

test("on: an admin's side effect still wins", () => {
  const policy = resolve(
    mcpTool(READ),
    installation(
      { default: 'writes', trustReadOnlyHints: true },
      { actions: { overrides: { ui_get: { sideEffect: 'write' } } } }
    )
  );
  assert.deepEqual([policy.sideEffect, policy.sideEffectSource], ['write', 'admin']);
  assert.equal(needsApproval(policy), true);
});

test('on: the tool is never a trusted read for parallel execution', () => {
  const inst = installation({ default: 'writes', trustReadOnlyHints: true });
  assert.equal(isTrustedReadOnly(mcpTool(READ), inst), false);
  const [stamped] = stampToolApproval(
    [{ ...mcpTool(READ), readOnly: true }],
    null,
    {},
    {
      getInstallation: () => inst
    }
  );
  assert.equal(stamped.sideEffectSource, 'annotation-trusted');
  assert.equal(stamped.readOnly, false);
  assert.equal(isTrustedReadOnly(stamped), false);
  // The stamp keeps the source, so the seam's re-resolve does not ask either.
  assert.equal(needsApproval(resolveToolApproval(stamped, null, null)), false);
});

test('the action tester still asks to confirm a trusted annotation', () => {
  assert.equal(
    testNeedsConfirmation({ sideEffect: 'read', sideEffectSource: 'annotation-trusted' }),
    true
  );
});

test('schema: trustReadOnlyHints is an optional boolean', () => {
  assert.equal(installedApprovalSchema.safeParse({ trustReadOnlyHints: true }).success, true);
  assert.equal(installedApprovalSchema.safeParse({ default: 'writes' }).success, true);
  assert.equal(installedApprovalSchema.safeParse({ trustReadOnlyHints: 'yes' }).success, false);
});

test('a pass on a trusted hint is logged with ids only; other passes are not', () => {
  const lines = [];
  const log = { info: (msg, meta) => lines.push({ msg, meta }) };
  const trusted = resolve(
    mcpTool(READ),
    installation({ default: 'writes', trustReadOnlyHints: true })
  );
  logTrustedReadOnlyPass(trusted, { toolId: 'github__ui_get' }, log);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].msg, 'Tool approval skipped: trusted read-only hint');
  assert.equal(lines[0].meta.sideEffectSource, 'annotation-trusted');
  assert.equal(lines[0].meta.toolId, 'github__ui_get');
  assert.equal(lines[0].meta.args, undefined);
  logTrustedReadOnlyPass(
    { approval: 'never', sideEffect: 'read', sideEffectSource: 'annotation-trusted' },
    {},
    log
  );
  logTrustedReadOnlyPass(
    { approval: 'writes', sideEffect: 'read', sideEffectSource: 'definition' },
    {},
    log
  );
  assert.equal(lines.length, 1);
});

test('the approval seam lets a trusted read through', async () => {
  const inst = installation({ default: 'writes', trustReadOnlyHints: true });
  const seam = approvalSeam({
    resolvePolicy: toolDef => resolveToolApproval(toolDef, null, {}, { installation: inst }),
    raise: () => {
      throw new Error('must not ask');
    }
  });
  const toolDef = mcpTool(READ);
  assert.equal(seam.mayTakeOver({}, { toolDef }), false);
  assert.equal(await seam.preTool({}, { toolDef, toolId: toolDef.id, call: { id: 'c1' } }), null);
});

test('an MCP App view call (ui_get) runs without approval once the hints are trusted', async () => {
  const raise = async () => {
    throw new Error('must not ask');
  };
  const call = approval =>
    requestViewToolCall({
      user: { id: 'u1' },
      appId: 'app',
      viewTool: {
        id: 'github__get_issue',
        _mcp: { serverId: 'github', originalName: 'get_issue' }
      },
      serverId: 'github',
      name: 'ui_get',
      args: { id: 1 },
      target: { name: 'ui_get', annotations: READ, inputSchema: { type: 'object' } },
      chatId: 'chat-1',
      canApprove: true,
      platform: {},
      getInstallation: () => installation(approval),
      interactionService: { raise }
    });
  assert.deepEqual(await call({ default: 'writes', trustReadOnlyHints: true }), { status: 'run' });
  // Off: the same call asks (no fingerprint baseline, so only `writes` decides).
  const asked = await call({ default: 'writes' }).catch(error => error);
  assert.equal(asked.message, 'must not ask');
});
