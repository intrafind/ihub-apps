// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Points each `@font-face` of a stylesheet at the URL of its woff2 file, and
 * drops the other formats (every browser the app supports reads woff2). A face
 * whose woff2 file is unknown keeps its declaration.
 *
 * @param {string} css - The stylesheet, with `url()`s relative to its folder
 * @param {string} folder - Its folder under `public/`, e.g. `fonts/Lato`
 * @param {Record<string, string>} urls - File URLs by path under `public/`
 * @returns {string}
 */
export function rewriteFontFaces(css, folder, urls) {
  return css.replace(/src:([^;]+);/g, (declaration, sources) => {
    const woff2 = /url\(\s*['"]?([^'")?#]+\.woff2)/.exec(sources);
    const url = woff2 && urls[`${folder}/${woff2[1]}`];
    return url ? `src: url(${JSON.stringify(url)}) format('woff2');` : declaration;
  });
}
