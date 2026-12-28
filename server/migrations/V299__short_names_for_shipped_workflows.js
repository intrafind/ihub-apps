// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V299 — Short names, plain descriptions and icons for the shipped workflows
 *
 * The names of the shipped workflows were cut on their cards, their
 * descriptions told the history of the workflow, and all had the same icon.
 * A name or description that is still the shipped one becomes the new one; one
 * an admin changed stays. An icon and a colour are added where there is none.
 * Steps, triggers and permissions are not touched.
 */
import crypto from 'node:crypto';

export const version = '299';
export const description = 'short_names_for_shipped_workflows';

/** The fingerprint of the name and the description each workflow was shipped with. */
const SHIPPED = {
  'approval-workflow': { name: 'b6dc3ed3533d98e5', description: 'c277207cbc27648e' },
  'autonomous-research': { name: '573156814858998d', description: '57f04033450e9363' },
  'claude-style-agent': { name: '3ef90965ecce821e', description: '5ba31739912c2bc7' },
  'claude-style-agent-phased': { name: 'aa43d867029a5f81', description: 'a54c9222200ff844' },
  'corpus-analysis': { name: '812bc6cf8893ac05', description: '29de054d07ddc799' },
  'document-analysis': { name: '6b37b60e2d93808b', description: '2600dce93b3cc564' },
  'iterative-research-human': { name: 'd2a087f77b2c3dc1', description: '371ef11bcb6b72b9' },
  'knowledge-qa': { name: 'f6a9016bfe870e57', description: '249fd5795c89d3e1' },
  'law-consultation-ifinder': { name: 'f60ef00864057f90', description: '726c2ca024d071d4' },
  'law-consultation-upload': { name: '612d771cb5375ce5', description: '159de3bb2426f2fc' },
  'research-assistant': { name: '3fb7739f94ef3f9e', description: '1abbe8af1748ebd6' },
  'topic-deep-dive': { name: '9ea637d6d1e751bd', description: 'f433d2461b9e646a' }
};

const sorted = value =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map(key => [key, value[key]])
      )
    : value;

const fingerprint = value =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify(sorted(value)) ?? '')
    .digest('hex')
    .slice(0, 16);

export async function up(ctx) {
  for (const [id, shipped] of Object.entries(SHIPPED)) {
    const path = `workflows/${id}.json`;
    if (!(await ctx.fileExists(path))) continue;
    let workflow;
    try {
      workflow = await ctx.readJson(path);
    } catch (error) {
      ctx.warn(`Skipped ${path}: ${error.message}`);
      continue;
    }
    // Only the version built from steps: an old one an admin changed has other texts.
    if (workflow?.schemaVersion !== 2) continue;
    const next = await ctx.readDefaultJson(path);
    const changes = {};
    for (const field of ['name', 'description']) {
      if (fingerprint(workflow[field]) === shipped[field]) changes[field] = next[field];
    }
    if (!workflow.icon && !workflow.color) {
      changes.icon = next.icon;
      changes.color = next.color;
    }
    if (Object.keys(changes).length === 0) continue;
    await ctx.writeJson(path, { ...workflow, ...changes });
    ctx.log(`Workflow ${id}: updated ${Object.keys(changes).join(', ')}`);
  }
}
