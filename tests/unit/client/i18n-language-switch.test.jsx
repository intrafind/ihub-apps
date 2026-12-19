// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Switching the language (#4385): components re-render when the language
 * changes, so the new language's texts must already be there at that moment,
 * or text rendered then stays in the default strings until a reload.
 */

jest.mock('../../../client/src/api', () => ({
  fetchTranslations: jest.fn(language =>
    Promise.resolve(
      language === 'de'
        ? { sidebar: { browseApps: 'Alle Apps' } }
        : { sidebar: { browseApps: 'Browse all apps' } }
    )
  ),
  fetchUIConfig: jest.fn(() => Promise.resolve({}))
}));

describe('i18nService.changeLanguage', () => {
  let i18nService;
  let i18n;

  beforeAll(async () => {
    localStorage.setItem('i18nextLng', 'en');
    ({ default: i18nService, i18n } = require('../../../client/src/services/i18nService'));
    await i18nService.whenReady(500);
  });

  it('has the new texts when the language changes, not only after', async () => {
    let textOnSwitch = null;
    const onChange = () => {
      textOnSwitch = i18n.t('sidebar.browseApps', 'Browse all apps');
    };
    i18n.on('languageChanged', onChange);

    await i18nService.changeLanguage('de');
    i18n.off('languageChanged', onChange);

    expect(textOnSwitch).toBe('Alle Apps');
  });

  it('re-renders on translations added later', () => {
    expect(i18n.options.react.bindI18nStore).toBe('added');
  });
});
