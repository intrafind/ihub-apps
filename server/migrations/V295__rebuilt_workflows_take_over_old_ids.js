// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V295 — The rebuilt default workflows take over the old ids
 *
 * A workflow of nodes and edges no longer starts (#3784). Every shipped one has
 * a rebuilt version made of steps. This migration puts the rebuilt version in
 * its place, so apps, group permissions, schedules, webhook addresses and
 * outside callers that name the old workflow keep working:
 *
 * - **One old workflow, one rebuilt one** (`knowledge-qa`): the file keeps its
 *   id and gets the rebuilt content. The copy that 5.8 shipped under a second
 *   id (`knowledge-qa-steps`) is removed, and references to it name the old id.
 * - **Several old workflows, one rebuilt one** (`corpus-analysis-direct`, …):
 *   the old file is removed and references to it name the rebuilt workflow.
 *   One with triggers keeps its id and gets the rebuilt content instead: a
 *   schedule or webhook, and the account it runs as, belong to the id.
 *
 * Only a file that is still as iHub shipped it is touched. A file counts as
 * shipped when its content has the fingerprint of a version iHub released
 * (whether it is switched on and its triggers do not count). A changed file, and
 * one installed from the marketplace, stays as it is: it does not start any
 * more, and Admin → Workflows names it.
 *
 * `server/defaults/workflows/` holds the rebuilt workflows under the same ids.
 */
import crypto from 'node:crypto';

export const version = '295';
export const description = 'rebuilt_workflows_take_over_old_ids';

/** Old id → the id 5.8 shipped its rebuilt version under. */
const TAKE_OVER = {
  'approval-workflow': 'approval-example',
  'knowledge-qa': 'knowledge-qa-steps',
  'document-analysis': 'document-analysis-steps',
  'research-assistant': 'research-assistant-steps',
  'topic-deep-dive': 'topic-deep-dive-steps',
  'iterative-research-human': 'iterative-research',
  'claude-style-agent': 'checked-task',
  'claude-style-agent-phased': 'planned-research'
};

/** Old id → the workflow that replaces it and its siblings. */
const FOLD = {
  'corpus-analysis-direct': 'corpus-analysis',
  'corpus-analysis-direct-v2': 'corpus-analysis',
  'corpus-analysis-decomposed': 'corpus-analysis',
  'corpus-analysis-decomposed-v2': 'corpus-analysis',
  'iterative-research-auto': 'autonomous-research',
  'iterative-research-auto-v2': 'autonomous-research',
  'stellungnahmen-review': 'law-consultation-upload',
  'stellungnahmen-review-v2': 'law-consultation-upload',
  'stellungnahmen-review-ifinder': 'law-consultation-ifinder',
  'stellungnahmen-review-ifinder-v2': 'law-consultation-ifinder'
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

/** Fingerprints of the shipped versions, also after earlier migrations changed them. */
const SHIPPED = {
  'approval-workflow': [
    '2baeebba94e75bbf',
    '3046aaf46d35e175',
    '4870ff81b26be97c',
    '70d4b1501ed0abbe',
    '75d0625e37c71be5',
    '8c58be95327a6e97',
    'a2470e74a512f76e',
    'a4462d4f88a80def',
    'a4642e16968b057a',
    'b3e8c87f960622b7',
    'bcb17c580f576f69',
    'c89890656c33c277',
    'e16052bdbe97e28f',
    'e27655edb5ecc053'
  ],
  'knowledge-qa': [
    '03d2ca9efbbdbb2c',
    '4941cc215f9cd4d4',
    '5b4b135ad2c9bc3e',
    '8d9ac50ccbb04260',
    'aee02a883ff03429',
    'b6d9b1525057b382'
  ],
  'document-analysis': [
    '7ddee4fae18f127f',
    '9e398fe0a9ba6989',
    'a962e70fbd9adb3c',
    'd566d59f2702d02b',
    'fe0ddf9340a2d4e0'
  ],
  'research-assistant': [
    '00b90dc81437bb69',
    '105f50c6d3d74349',
    '1da669fc339f91fd',
    '21842c8b4a13eb99',
    '45d06aa00daef3a8',
    '5aa49e3fd42eba16',
    '6618ec09b9095878',
    '73e752f0fd658b6b',
    '89a4662de04258bb',
    'a86b2f3b30bcd7c4',
    'b29fe512bff903bf',
    'baca5761aecf7f0a',
    'ecea2a8fb1631e8c'
  ],
  'topic-deep-dive': ['463721f196cb9c95', '4ddad8366cb95a09', 'af9612a2c5e39b55'],
  'iterative-research-human': [
    '093bb526aa06b07c',
    '16430ab1fdbdc4e4',
    '1f03016d1b8d6191',
    '31b9941424dd96b1',
    '3304c2f2ebf2b38b',
    '54eecd60bbfeb28b',
    '598b49448dfd2bda',
    '6667d6491b00c544',
    '6cbc1a17a9f33596',
    '6f18577cb1a7669b',
    '7d6f57e1f038067e',
    '9676b8a77a44b78d',
    'a2440ea6d8b7786f',
    'a784eeab4db6b00a',
    'b27e1677917b1a9f',
    'bb90220ab5109268',
    'e1c1a28fdf64c9f9',
    'ec88f99fe003a767'
  ],
  'claude-style-agent': [
    '0fb54d87326015c2',
    '152f7ba1ffe602c6',
    '23444b6827a23f88',
    '4a957538ec0fa6db',
    '5ac34a9b8b75dabf',
    '671e189b42852d8d',
    '828efbcfff756c12',
    '8d2006e6eec28cd6',
    'a8116c61e0954071',
    'bfef5854ba7f4b4d',
    'c153ca3d544d6460',
    'faac98092f899720'
  ],
  'claude-style-agent-phased': [
    '20b12556e4533db4',
    '36f92a2e317936ef',
    '3d5a58353eb279e8',
    '5846c78cd256bf40',
    '5e2ed431dcfbc292',
    '92b85cbe21256b99',
    'b3bf60f5328cc80c',
    'c5137fb37b408980'
  ],
  'corpus-analysis-direct': [
    '904bcadb0dbcfb6b',
    '9a92fe0c7dfe5e03',
    '9cc55b09a9cd318c',
    'd509d22688619caf',
    'e8465f091dce99c4'
  ],
  'corpus-analysis-direct-v2': [
    '94f571dcbadb0184',
    'ad83ec9eaf6762ed',
    'baea2fc808c1384f',
    'f48611214e6732e6',
    'ff224cffad40424a'
  ],
  'corpus-analysis-decomposed': [
    '0c68bb690f3bb537',
    '46cfa4caba3cddf8',
    '5e246e9c2e84b8c6',
    '67797df6f8487356',
    '68cccaf21215b1da',
    '69cdf49229ebd3b4',
    'faf408c6e467a232'
  ],
  'corpus-analysis-decomposed-v2': [
    '0403fe7a8a561d5a',
    '23978d9d4a0bc35b',
    '33482f19c46093d9',
    '6d06fc7d0bf62bb2',
    '82d668641d5eb7dc',
    'e1d796aa26be483a',
    'ef15a7ccd6ae1267',
    'f56e3d1bbd36e448',
    'f6f228471a488378'
  ],
  'iterative-research-auto': [
    '098a33ae613f0380',
    '10c07c1b77d12f1f',
    '1dabb1c404698df4',
    '244180e201e01db7',
    '3ac821008bdc6ec9',
    '6694b676ed717c43',
    '6c431afd7f04b92f',
    '6d47d320806dbdae',
    '9a4c8d6dfffb182b',
    '9f7e1d152fc7765c',
    'ac39156ad49a60db',
    'b3c79c45e57286a0',
    'b45b5912fb710182',
    'bd7ee201d658b384',
    'd7bca0000a9e4ecc',
    'db5e96b11ac2c865'
  ],
  'iterative-research-auto-v2': [
    '2c504b896bb2a677',
    '2e365bf1d48532b5',
    '311590e16c413e5c',
    '3b1291d78da36aac',
    '4f2ee6db2d8fbafa',
    'a6cf6478e42f0371'
  ],
  'stellungnahmen-review': ['0a8acd5888e46cff', '162225201491ca19', 'bd5c8645360627bd'],
  'stellungnahmen-review-v2': ['03bceae9ed077bca', '85675a11e4808b6d', 'c564d29455251ba4'],
  'stellungnahmen-review-ifinder': [
    '095ca7dc879b91ce',
    '212130689774a41b',
    '33ff454d4581f149',
    '5df11d58bdb28ffb',
    '68cbeaf74ea04cbb',
    '6f69e37c6101f004',
    '7e981a2a44670f32',
    'a2957236acb97269',
    'ae3504c2e4650d21',
    'ae7821051305f3a0',
    'caa8aa6de9df1eea',
    'db8485a1f5d431ba',
    'e114b463152f79c7'
  ],
  'stellungnahmen-review-ifinder-v2': ['5956957a0fa1a1ce', '76952b8668a0549d', 'bf674f3635ac3374'],
  'approval-example': [
    '26c0c59ec248697f',
    '8d211ad92678368a',
    'd034bd7b0ca3bd7a',
    'e5a33d17890e1af8'
  ],
  'knowledge-qa-steps': ['53165cc16e2ad24f', 'dd035919f89ae535'],
  'document-analysis-steps': ['336f0dd30d77a1de', '405d5ff9e7236915'],
  'research-assistant-steps': ['01a89d9dcc1e49e4', '7d4f233260df98fc'],
  'topic-deep-dive-steps': [
    '3faa35d39aaf47bd',
    '456b315729506b0e',
    '6a287e8d09736a60',
    '7dfa74ab0a485b80'
  ],
  'iterative-research': [
    '0ba17d06d568e231',
    '27b077dd19c8741a',
    '38bae544d63bd448',
    '3e38bc47a1b7bb17',
    '86f041b78bf2efef',
    'f12bbe2686c7a7ed'
  ],
  'checked-task': ['70a2ee7d5d87b57c', '8849356e534407d1'],
  'planned-research': ['b05e2b56ca18340e', 'bc06da86b3ba9688']
};

const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, sorted(value[key])])
  );
}

/** The fingerprint of a workflow, without its switch and its triggers. */
export function fingerprint(workflow) {
  const { enabled: _enabled, triggers: _triggers, ...rest } = workflow;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(sorted(rest)))
    .digest('hex')
    .slice(0, 16);
}

const isShipped = (id, workflow) => SHIPPED[id].includes(fingerprint(workflow));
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

export async function up(ctx) {
  const installations = (await readJsonSafe(ctx, 'config/installations.json'))?.installations || {};
  const isInstalled = id => Object.hasOwn(installations, `workflow:${id}`);
  /** Whether the file is one of ours, unchanged. */
  const isOurs = (id, workflow) =>
    workflow.id === id && !isInstalled(id) && isShipped(id, workflow);
  const renamed = new Map();

  for (const [id, twinId] of Object.entries(TAKE_OVER)) {
    let current = await readJsonSafe(ctx, fileOf(id));
    if (current && isOurs(id, current)) {
      await replaceContent(ctx, id, current, id);
      current = await ctx.readJson(fileOf(id));
    }
    if (current?.schemaVersion !== 2) {
      if (current) ctx.warn(`Left workflow ${id} as it is: it was changed or installed here`);
      continue;
    }
    // The second copy goes, unless an admin made it their own.
    const twin = await readJsonSafe(ctx, fileOf(twinId));
    if (!twin || !isOurs(twinId, twin) || hasTriggers(twin)) continue;
    const enabled = twin.enabled !== false;
    if ((current.enabled !== false) !== enabled) {
      await ctx.writeJson(fileOf(id), { ...current, enabled });
    }
    await ctx.deleteFile(fileOf(twinId));
    renamed.set(twinId, id);
    ctx.log(`Removed workflow ${twinId}: it is now ${id}`);
  }

  for (const [id, targetId] of Object.entries(FOLD)) {
    const current = await readJsonSafe(ctx, fileOf(id));
    if (!current) continue;
    if (!isOurs(id, current)) {
      if (current.schemaVersion !== 2) {
        ctx.warn(`Left workflow ${id} as it is: it was changed or installed here`);
      }
      continue;
    }
    if (hasTriggers(current)) {
      await replaceContent(ctx, id, current, targetId);
      continue;
    }
    await ctx.deleteFile(fileOf(id));
    renamed.set(id, targetId);
    ctx.log(`Removed workflow ${id}: ${targetId} replaces it`);
  }

  if (renamed.size > 0) await rewriteReferences(ctx, renamed);
}
