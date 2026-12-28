// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V297 — The rebuilt workflows also replace old ones that iHub's own
 * migrations changed
 *
 * V295 replaces an old default workflow only when its content has a known
 * fingerprint. Its list missed what earlier migrations left behind on
 * installations that started with 5.2 to 5.6: the project link of `knowledge-qa`
 * (V174), the search engine of the workflows with web search where a Brave key
 * was set (V195, V204), an edge id of `corpus-analysis-decomposed-v2` (V153) and
 * the first versions of `stellungnahmen-review-ifinder`. V295 took these files
 * for changed by an admin and left them, so they no longer start.
 *
 * This migration does for these fingerprints what V295 does for the others.
 * They come from replaying the migrations on the defaults of every 5.x release.
 * A workflow somebody changed stays as it is.
 */
import { fingerprint } from './V295__rebuilt_workflows_take_over_old_ids.js';

export const version = '297';
export const description = 'replace_workflows_changed_by_migrations';

/** Old id → the id 5.8 shipped its rebuilt version under. */
const TAKE_OVER = {
  'knowledge-qa': 'knowledge-qa-steps',
  'research-assistant': 'research-assistant-steps',
  'claude-style-agent': 'checked-task',
  'claude-style-agent-phased': 'planned-research'
};

/** Old id → the workflow that replaces it and its siblings. */
const FOLD = {
  'corpus-analysis-decomposed-v2': 'corpus-analysis',
  'stellungnahmen-review-ifinder': 'law-consultation-ifinder'
};

/** Old input name → its name in the rebuilt workflow, where it changed. */
const INPUTS = {
  analysisType: 'focus',
  _document: 'documents',
  userQuestion: 'question',
  topicSeeds: 'topics',
  userPrompt: 'focus',
  searchProfile: 'profile',
  filter: 'filters'
};

/** Fingerprints V295 did not know, and those of the second copies. */
const SHIPPED = {
  'knowledge-qa': '95869a447441d5a6',
  'research-assistant': '177979d151bf6b13 1e3b8d54a36730e1',
  'claude-style-agent': '2ca971737bf6cce5',
  'claude-style-agent-phased': 'c1de091296f1be6a',
  'corpus-analysis-decomposed-v2': '5740052db4af5c6c',
  'stellungnahmen-review-ifinder': 'af3a48f24e75f1a1 f5baf4c0a71dee96',
  'knowledge-qa-steps': '53165cc16e2ad24f dd035919f89ae535',
  'research-assistant-steps': '01a89d9dcc1e49e4 7d4f233260df98fc',
  'checked-task': '70a2ee7d5d87b57c 8849356e534407d1',
  'planned-research': 'b05e2b56ca18340e bc06da86b3ba9688'
};

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

const isShipped = (id, workflow) => SHIPPED[id].split(' ').includes(fingerprint(workflow));
const hasTriggers = workflow => Array.isArray(workflow.triggers) && workflow.triggers.length > 0;
const fileOf = id => `workflows/${id}.json`;

async function readJsonSafe(ctx, path) {
  if (!(await ctx.fileExists(path))) return null;
  try {
    const data = await ctx.readJson(path);
    return isPlainObject(data) ? data : null;
  } catch (error) {
    ctx.warn(`Skipped ${path}: ${error.message}`);
    return null;
  }
}

/** The triggers of an old workflow, their start data named and limited as the new Start step takes it. */
function carriedTriggers(triggers, rebuilt) {
  const inputs = rebuilt.steps.find(step => step.kind === 'start')?.inputs || {};
  return triggers.map(trigger => {
    if (!isPlainObject(trigger?.initialData)) return trigger;
    const initialData = {};
    for (const [name, value] of Object.entries(trigger.initialData)) {
      const next = INPUTS[name] || name;
      if (Object.hasOwn(inputs, next)) initialData[next] = value;
    }
    return { ...trigger, initialData };
  });
}

/** Put the rebuilt content into the file of an old workflow. */
async function replaceContent(ctx, id, old, defaultId) {
  const rebuilt = await ctx.readDefaultJson(fileOf(defaultId));
  const shippedOff = id.startsWith('claude-style-agent');
  await ctx.writeJson(fileOf(id), {
    ...rebuilt,
    id,
    // One an admin switched off stays off.
    ...(old.enabled === false && !shippedOff ? { enabled: false } : {}),
    ...(hasTriggers(old) ? { triggers: carriedTriggers(old.triggers, rebuilt) } : {})
  });
  ctx.log(`Workflow ${id} is now the version built from steps`);
}

/** Every string in `value` that names a renamed workflow: a list entry, a tool or a skill id. */
function renamedReference(value, renamed) {
  const match = /^(workflow__|workflow_)?(.+)$/.exec(value);
  const next = match && renamed.get(match[2]);
  return next ? `${match[1] || ''}${next}` : value;
}

/** Rewrite the list `obj[key]`, without naming a workflow twice. Returns whether it changed. */
function rewriteList(obj, key, renamed) {
  if (!isPlainObject(obj) || !Array.isArray(obj[key])) return false;
  const next = [
    ...new Set(
      obj[key].map(entry => (typeof entry === 'string' ? renamedReference(entry, renamed) : entry))
    )
  ];
  if (JSON.stringify(next) === JSON.stringify(obj[key])) return false;
  obj[key] = next;
  return true;
}

function rewriteField(obj, key, renamed) {
  if (!isPlainObject(obj) || typeof obj[key] !== 'string') return false;
  const next = renamedReference(obj[key], renamed);
  if (next === obj[key]) return false;
  obj[key] = next;
  return true;
}

async function updateFile(ctx, path, change) {
  const data = await readJsonSafe(ctx, path);
  if (!data || !change(data)) return;
  await ctx.writeJson(path, data);
  ctx.log(`Updated workflow references in ${path}`);
}

/** Steps of a workflow, those inside a For each included. */
function allSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.flatMap(step => [step, ...allSteps(step?.steps)]);
}

async function rewriteReferences(ctx, renamed) {
  for (const file of await ctx.listFiles('apps', '*.json')) {
    await updateFile(ctx, `apps/${file}`, app => rewriteList(app, 'workflows', renamed));
  }
  for (const file of await ctx.listFiles('workflows', '*.json')) {
    await updateFile(ctx, `workflows/${file}`, workflow =>
      allSteps(workflow.steps)
        .map(step => rewriteList(step, 'tools', renamed))
        .some(Boolean)
    );
  }
  for (const file of await ctx.listFiles('agents/profiles', '*.json')) {
    await updateFile(ctx, `agents/profiles/${file}`, profile =>
      [
        rewriteList(profile, 'workflows', renamed),
        rewriteField(profile.workflow, 'workflowId', renamed)
      ].some(Boolean)
    );
  }
  await updateFile(ctx, 'config/groups.json', config =>
    Object.values(isPlainObject(config.groups) ? config.groups : {})
      .map(group => rewriteList(group?.permissions, 'workflows', renamed))
      .some(Boolean)
  );
  await updateFile(ctx, 'config/platform.json', platform =>
    rewriteField(platform.mcpServer?.a2a, 'defaultSkill', renamed)
  );
}

export async function precondition(ctx) {
  return (await ctx.listFiles('workflows', '*.json')).length > 0;
}

/** The rebuilt content under the old id; its second copy goes. Returns whether references to the copy move. */
async function takeOver(ctx, id, twinId, isOurs) {
  const old = await readJsonSafe(ctx, fileOf(id));
  if (!old || !isOurs(id, old)) return false;
  await replaceContent(ctx, id, old, id);
  // The second copy goes, unless an admin made it their own.
  const twin = await readJsonSafe(ctx, fileOf(twinId));
  if (!twin || !isOurs(twinId, twin) || hasTriggers(twin)) return false;
  const current = await ctx.readJson(fileOf(id));
  const enabled = twin.enabled !== false;
  if ((current.enabled !== false) !== enabled) {
    await ctx.writeJson(fileOf(id), { ...current, enabled });
  }
  await ctx.deleteFile(fileOf(twinId));
  ctx.log(`Removed workflow ${twinId}: it is now ${id}`);
  return true;
}

/** An old workflow another one replaces. Returns whether references to it move. */
async function fold(ctx, id, targetId, isOurs) {
  const old = await readJsonSafe(ctx, fileOf(id));
  if (!old || !isOurs(id, old)) return false;
  if (hasTriggers(old)) {
    await replaceContent(ctx, id, old, targetId);
    return false;
  }
  await ctx.deleteFile(fileOf(id));
  ctx.log(`Removed workflow ${id}: ${targetId} replaces it`);
  return true;
}

export async function up(ctx) {
  const installations = (await readJsonSafe(ctx, 'config/installations.json'))?.installations || {};
  const isInstalled = id => Object.hasOwn(installations, `workflow:${id}`);
  /** Whether the file is one of ours, unchanged. */
  const isOurs = (id, workflow) =>
    workflow.id === id && !isInstalled(id) && isShipped(id, workflow);
  const renamed = new Map();

  for (const [id, twinId] of Object.entries(TAKE_OVER)) {
    if (await takeOver(ctx, id, twinId, isOurs)) renamed.set(twinId, id);
  }
  for (const [id, targetId] of Object.entries(FOLD)) {
    if (await fold(ctx, id, targetId, isOurs)) renamed.set(id, targetId);
  }
  if (renamed.size > 0) await rewriteReferences(ctx, renamed);
}
