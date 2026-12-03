// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The header brand of the shipped ui.json refers to `product.nameShort` and
 * `product.nameAdditive`, so it reads "iHub Apps" and follows a renamed product.
 */
import '@testing-library/jest-dom';
import { render } from '@testing-library/react';
import i18next from 'i18next';
import en from '../../../shared/i18n/en.json';
import uiDefaults from '../../../server/defaults/config/ui.json';

const mockI18n = i18next.createInstance();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockI18n.t.bind(mockI18n), i18n: mockI18n })
}));

const BrandTitle = require('../../../client/src/shared/components/BrandTitle').default;

beforeAll(async () => {
  await mockI18n.init({
    lng: 'en',
    // A copy: addResource below writes into the resources it was given.
    resources: { en: { translation: structuredClone(en) } },
    interpolation: { escapeValue: false }
  });
});

afterEach(() => {
  mockI18n.addResource('en', 'translation', 'product.nameShort', 'iHub');
  mockI18n.addResource('en', 'translation', 'product.nameAdditive', 'Apps');
});

describe('BrandTitle', () => {
  it('reads the product name from the translations', () => {
    expect(mockI18n.t('product.name')).toBe('iHub Apps');
    const { container } = render(<BrandTitle uiConfig={uiDefaults} currentLanguage="en" />);
    expect(container).toHaveTextContent(/^iHub Apps$/);
  });

  it('follows a renamed product', () => {
    mockI18n.addResource('en', 'translation', 'product.nameShort', 'Acme');
    mockI18n.addResource('en', 'translation', 'product.nameAdditive', 'Assist');
    const { container } = render(<BrandTitle uiConfig={uiDefaults} currentLanguage="en" />);
    expect(container).toHaveTextContent(/^Acme Assist$/);
    expect(mockI18n.t('product.name')).toBe('Acme Assist');
  });

  it('falls back to the translations when ui.json has no brand', () => {
    const { container } = render(<BrandTitle uiConfig={{}} currentLanguage="en" />);
    expect(container).toHaveTextContent(/^iHub Apps$/);
  });
});
