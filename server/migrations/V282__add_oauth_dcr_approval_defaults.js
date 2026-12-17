// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V282 — Add the approval settings for dynamic client registration
 *
 * `oauth.dcr.approvalMode` decides whether a client registered at
 * `/api/oauth/register` can be used at once (`auto`) or waits for an
 * administrator (`approval`). `auto` is how every installation behaved before
 * the setting existed, so upgrades change nothing.
 *
 * `oauth.dcr.autoApproveRedirectHosts` only matters under `approval`: a client
 * whose redirect URIs are all https URIs on these hosts skips the wait.
 * `["claude.ai"]` matches the trusted host the CIMD settings ship with, so an
 * administrator who switches approval on lets Claude on the web through and
 * holds back everything else.
 *
 * Installations without a `dcr` section are left alone: the feature is not
 * configured there and the code defaults apply.
 */

export const version = '282';
export const description = 'Add OAuth dynamic client registration approval defaults';

export async function precondition(ctx) {
  return await ctx.fileExists('config/platform.json');
}

export async function up(ctx) {
  const config = await ctx.readJson('config/platform.json');
  const dcr = config.oauth?.dcr;

  if (!dcr || typeof dcr !== 'object') {
    ctx.log('platform.json has no oauth.dcr section — no changes needed');
    return;
  }

  const added = [];
  if (dcr.approvalMode === undefined) {
    dcr.approvalMode = 'auto';
    added.push('approvalMode');
  }
  if (dcr.autoApproveRedirectHosts === undefined) {
    dcr.autoApproveRedirectHosts = ['claude.ai'];
    added.push('autoApproveRedirectHosts');
  }

  if (added.length === 0) {
    ctx.log('oauth.dcr approval settings already present — no changes needed');
    return;
  }

  await ctx.writeJson('config/platform.json', config);
  ctx.log(`Added oauth.dcr defaults: ${added.join(', ')}`);
}
