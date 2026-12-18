// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * draw.io diagrams in a chat (Edit in draw.io): which files open in the
 * draw.io editor, what the editor may save back, and the address the editor
 * is opened at. One module for the server's checks and the client's button
 * and dialog, so the two agree on what a diagram is.
 *
 * The editor runs in embed mode with the JSON protocol: it tells its parent
 * window it is ready (`{event: 'init'}`), the parent sends the diagram
 * (`{action: 'load', xml}`), and Save & Exit sends it back
 * (`{event: 'save', xml, exit: true}`). Exit without saving sends
 * `{event: 'exit'}`. See https://www.drawio.com/doc/faq/embed-mode.
 *
 * @module shared/diagramFiles
 */

/** Longest file name a version is given (the artifact store's own cap). */
const MAX_NAME_CHARS = 200;

/**
 * Whether a stored chat file is a draw.io diagram the editor can open: a text
 * file named `*.drawio`. A descriptor without a kind (a generated file card)
 * is judged by its name.
 *
 * @param {unknown} artifact - Artifact descriptor (`kind`, `name`).
 * @returns {boolean}
 */
export function isDiagramFile(artifact) {
  return (
    !!artifact &&
    typeof artifact === 'object' &&
    (artifact.kind === undefined || artifact.kind === 'code') &&
    typeof artifact.name === 'string' &&
    /\.drawio$/i.test(artifact.name)
  );
}

/**
 * Whether text is a draw.io diagram as the editor saves it: an `<mxfile>`
 * document, or a bare `<mxGraphModel>`. Leading whitespace, a byte-order mark
 * and an XML declaration are allowed.
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isDiagramXml(text) {
  if (typeof text !== 'string') return false;
  const body = text
    .replace(/^\uFEFF/, '')
    .trimStart()
    .replace(/^<\?xml[^>]{0,200}\?>\s*/, '');
  return /^<(mxfile|mxGraphModel)[\s>/]/.test(body);
}

/**
 * The name the next edited version of a diagram is saved under:
 * `plan.drawio` → `plan v2.drawio`, then `plan v3.drawio`, skipping names the
 * answer already holds.
 *
 * @param {string} originalName - Name of the file the versions start from.
 * @param {string[]} takenNames - Names of the versions already saved.
 * @returns {string}
 */
export function nextDiagramVersionName(originalName, takenNames = []) {
  const name = typeof originalName === 'string' && originalName ? originalName : 'diagram.drawio';
  const stem = name.replace(/\.drawio$/i, '') || 'diagram';
  const taken = new Set(takenNames.map(entry => String(entry).toLowerCase()));
  let version = Math.max(2, taken.size + 1);
  let candidate;
  do {
    const suffix = ` v${version}.drawio`;
    candidate = `${stem.slice(0, MAX_NAME_CHARS - suffix.length)}${suffix}`;
    version += 1;
  } while (taken.has(candidate.toLowerCase()));
  return candidate;
}

/**
 * The address the draw.io editor is opened at, in embed mode with the JSON
 * protocol and one Save & Exit button.
 *
 * @param {string} editorUrl - The editor's address (`artifacts.diagramEditor.url`).
 * @param {Object} [options]
 * @param {string} [options.lang] - The UI language, e.g. `de`.
 * @returns {string}
 */
export function diagramEditorFrameUrl(editorUrl, { lang } = {}) {
  const url = new URL(editorUrl);
  url.searchParams.set('embed', '1');
  url.searchParams.set('proto', 'json');
  url.searchParams.set('spin', '1');
  url.searchParams.set('noSaveBtn', '1');
  url.searchParams.set('libraries', '1');
  if (typeof lang === 'string' && /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(lang)) {
    url.searchParams.set('lang', lang.split('-')[0]);
  }
  return url.toString();
}
