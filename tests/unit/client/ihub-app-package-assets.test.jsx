// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The static files of the npm package `<ihub-app>` come from the host's build
 * (client/src/embed/packageAssets.js registers them in utils/packageAssets.js):
 * the font stylesheets point at the fonts' URLs there, and an icon of the
 * package is shown from its URL even when the host's bundler made it a
 * `data:` URL.
 */
import fs from 'node:fs';
import path from 'node:path';
import { render } from '@testing-library/react';
import { rewriteFontFaces } from '../../../client/src/embed/fontFaces';
import { getPackageAssetUrl, setPackageAssets } from '../../../client/src/utils/packageAssets';

// runtimeBasePath uses `import.meta`, which the Jest transform cannot parse.
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildAssetUrl: p => `https://ihub.example.com/${p.replace(/^\//, '')}`
}));

const Icon = require('../../../client/src/shared/components/Icon').default;

const PUBLIC = path.resolve(__dirname, '../../../client/public');

afterEach(() => setPackageAssets(null));

describe('the font stylesheets', () => {
  test.each([
    ['fonts/Inter Web', 'inter.css'],
    ['fonts/Lato', 'lato.css']
  ])('every face of %s points at its woff2 file in the host build', (folder, file) => {
    const css = fs.readFileSync(path.join(PUBLIC, folder, file), 'utf8');
    const urls = Object.fromEntries(
      fs
        .readdirSync(path.join(PUBLIC, folder))
        .filter(name => name.endsWith('.woff2'))
        .map(name => [`${folder}/${name}`, `https://portal.example.com/static/${name}`])
    );

    const result = rewriteFontFaces(css, folder, urls);

    const faces = result.match(/@font-face/g).length;
    const sources = [...result.matchAll(/src:([^;]+);/g)].map(match => match[1].trim());
    expect(sources).toHaveLength(faces);
    for (const source of sources) {
      expect(source).toMatch(
        /^url\("https:\/\/portal\.example\.com\/static\/[^"]+\.woff2"\) format\('woff2'\)$/
      );
    }
  });

  test('a face whose woff2 file is unknown keeps its declaration', () => {
    const css = "@font-face { font-family: 'X'; src: url('x.woff2') format('woff2'); }";
    expect(rewriteFontFaces(css, 'fonts/X', {})).toBe(css);
  });
});

describe('the package files', () => {
  test('are found by their path under public/, with or without a leading slash', () => {
    setPackageAssets({ 'icons/apps-svg-logo.svg': 'https://portal.example.com/static/a.svg' });
    expect(getPackageAssetUrl('/icons/apps-svg-logo.svg')).toBe(
      'https://portal.example.com/static/a.svg'
    );
    expect(getPackageAssetUrl('icons/apps-svg-logo.svg')).toBe(
      'https://portal.example.com/static/a.svg'
    );
    expect(getPackageAssetUrl('/uploads/logo.png')).toBeNull();
  });

  test('are only the registered ones, not what every object has', () => {
    setPackageAssets({});
    expect(getPackageAssetUrl('/constructor')).toBeNull();
  });

  test('are none outside the package', () => {
    expect(getPackageAssetUrl('/icons/apps-svg-logo.svg')).toBeNull();
  });
});

describe('<Icon> with a file icon', () => {
  const DATA_URL = 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E';

  test("shows the package's own file, also as a data: URL", () => {
    setPackageAssets({ 'icons/apps-svg-logo.svg': DATA_URL });
    const { container } = render(<Icon name="apps-svg-logo" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(DATA_URL);
  });

  test('takes another file from the iHub server', () => {
    setPackageAssets({});
    const { container } = render(<Icon name="custom-icon" />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://ihub.example.com/icons/custom-icon.svg'
    );
  });
});
