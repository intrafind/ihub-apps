// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the app does differently in a host page (`<ihub-app api-base>`):
 * drops outside the element are the host's, and the theme stylesheet sets its
 * variables on the element.
 */
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: endpoint => `https://ihub.example.com/api/${endpoint}`,
  buildAssetUrl: asset => asset
}));

const load = () => {
  jest.resetModules();
  return {
    ...require('../../../client/src/utils/elementEmbed'),
    ...require('../../../client/src/shared/theme/loadThemeStylesheet')
  };
};

/** Dispatches a drop on `target` and returns what the window listener decides. */
function outside(target, isOutsideElementEmbed) {
  let result;
  const listener = event => (result = isOutsideElementEmbed(event));
  window.addEventListener('drop', listener);
  target.dispatchEvent(new Event('drop', { bubbles: true, composed: true }));
  window.removeEventListener('drop', listener);
  return result;
}

beforeEach(() => {
  document.body.innerHTML = '<textarea></textarea><ihub-app><p>app</p></ihub-app>';
});

test('a drop outside the element belongs to the host page', () => {
  const { setElementEmbed, isOutsideElementEmbed } = load();
  setElementEmbed();
  expect(outside(document.querySelector('textarea'), isOutsideElementEmbed)).toBe(true);
  expect(outside(document.querySelector('ihub-app p'), isOutsideElementEmbed)).toBe(false);
});

test("on iHub's own page every drop is the app's", () => {
  const { isOutsideElementEmbed } = load();
  expect(outside(document.querySelector('textarea'), isOutsideElementEmbed)).toBe(false);
});

test('the theme stylesheet is requested for the element only in a host page', () => {
  const { setElementEmbed, themeStylesheetUrl } = load();
  expect(themeStylesheetUrl()).toBe('https://ihub.example.com/api/theme.css');
  expect(themeStylesheetUrl(1)).toBe('https://ihub.example.com/api/theme.css?v=1');
  setElementEmbed();
  expect(themeStylesheetUrl()).toBe('https://ihub.example.com/api/theme.css?scope=element');
  expect(themeStylesheetUrl(1)).toBe('https://ihub.example.com/api/theme.css?scope=element&v=1');
});
