// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V300 — The secret of a workflow webhook is stored encrypted
 *
 * `triggers[].secret` of the workflow files was clear text. It is encrypted
 * with the installation's key now, like the secrets in `platform.json`. The
 * secret itself stays the same, so the systems that call the webhook need no
 * new one. An encrypted secret is left alone.
 */
export const version = '300';
export const description = 'encrypt_workflow_webhook_secrets';

/**
 * @param {Object} ctx
 * @param {{ crypto?: { isEncrypted: (v: string) => boolean, encrypt: (v: string) => string } }} [deps]
 *   The installation's encryption, for tests.
 */
export async function up(ctx, deps = {}) {
  let tools = deps.crypto || null;
  let sealed = 0;
  for (const file of await ctx.listFiles('workflows', '*.json')) {
    const path = `workflows/${file}`;
    let workflow;
    try {
      workflow = await ctx.readJson(path);
    } catch (error) {
      ctx.warn(`${path} could not be read, its webhook secrets stay as they are: ${error.message}`);
      continue;
    }
    if (!Array.isArray(workflow?.triggers)) continue;
    if (!tools) {
      const { default: tokenStorage } = await import('../services/TokenStorageService.js');
      // Migrations run before the server loads its key; a server that has none
      // creates it here, once, as the start would.
      if (!tokenStorage.encryptionKey) await tokenStorage.initializeEncryptionKey();
      tools = {
        isEncrypted: value => tokenStorage.isEncrypted(value),
        encrypt: value => tokenStorage.encryptString(value)
      };
    }
    let changed = 0;
    const triggers = workflow.triggers.map(trigger => {
      const secret = trigger?.secret;
      if (typeof secret !== 'string' || !secret || tools.isEncrypted(secret)) return trigger;
      changed += 1;
      return { ...trigger, secret: tools.encrypt(secret) };
    });
    if (changed === 0) continue;
    await ctx.writeJson(path, { ...workflow, triggers });
    sealed += changed;
  }
  if (sealed > 0) ctx.log(`Encrypted ${sealed} webhook secret(s) in the workflow files`);
}
