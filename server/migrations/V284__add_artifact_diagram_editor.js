// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V284 — Edit in draw.io
 *
 * A `.drawio` file in a chat can now be opened in the draw.io editor (embed
 * mode), and Save keeps the edited diagram as a new file next to the original.
 * `artifacts.diagramEditor.url` is the editor's address: the public
 * https://embed.diagrams.net/ or an installation's own draw.io server.
 *
 * Seeded on, so the setting is visible in Admin → Artifacts; values an
 * installation already set are kept.
 */

export const version = '284';
export const description = 'add_artifact_diagram_editor';

export async function precondition(ctx) {
  return await ctx.fileExists('config/platform.json');
}

export async function up(ctx) {
  const platform = await ctx.readJson('config/platform.json');

  ctx.setDefault(platform, 'artifacts.diagramEditor.enabled', true);
  ctx.setDefault(platform, 'artifacts.diagramEditor.url', 'https://embed.diagrams.net/');

  await ctx.writeJson('config/platform.json', platform);
  ctx.log('Added artifacts.diagramEditor (enabled, https://embed.diagrams.net/)');
}
