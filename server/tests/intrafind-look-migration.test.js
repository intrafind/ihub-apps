// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The logic of the IntraFind look migration (#4223),
 * server/migrations/support/intrafindLookMigration.js: one test per row of the
 * migration table (concepts/ifinder-design-alignment/README.md, "What the
 * migration does with existing installs"), idempotence, and a ui.json with
 * everything customised. The numbered migration is V276__intrafind_look.js
 * (server/tests/migration-v276.test.js).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STOCK_HEADER_COLOR,
  STOCK_THEME,
  canonicalColour,
  hasCustomCss,
  migrateUiToIntrafindLook
} from '../migrations/support/intrafindLookMigration.js';
import { STOCK_THEME_VALUES } from '../../shared/theme/themeDefaults.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const shippedUi = () =>
  JSON.parse(fs.readFileSync(path.join(here, '..', 'defaults', 'config', 'ui.json'), 'utf8'));

/**
 * The `theme` a 5.x release shipped in server/defaults/config/ui.json. The
 * defaults now hold the migrated result (an empty theme), so the fixture keeps
 * the old values.
 */
const RELEASE_THEME = Object.freeze({
  primaryColor: '#4f46e5',
  primaryDark: '#4338ca',
  accentColor: '#10b981',
  backgroundColor: '#f5f7f8',
  surfaceColor: '#ffffff',
  textColor: '#1a1a2e',
  textMutedColor: '#6b7280',
  darkMode: {
    primaryColor: '#4f46e5',
    backgroundColor: '#1a1a2e',
    surfaceColor: '#16213e',
    textColor: '#f5f5f5',
    textMutedColor: '#a0a0a0'
  }
});

/** A ui.json of a 5.x release install: the shipped ui.json with the 5.x theme, without `look`. */
const releaseUi = () => ({ ...shippedUi(), theme: structuredClone(RELEASE_THEME) });

const types = actions => actions.map(action => `${action.type} ${action.path}`);

describe('the snapshot of the stock values', () => {
  it('equals shared/theme/themeDefaults.js and the shipped ui.json', () => {
    assert.deepEqual(STOCK_THEME, STOCK_THEME_VALUES);
    assert.equal(shippedUi().header.defaultColor, STOCK_HEADER_COLOR);
  });

  it('leaves nothing to change in the shipped ui.json (iHub 5.8 defaults)', () => {
    const { config, actions } = migrateUiToIntrafindLook(shippedUi());
    assert.deepEqual(actions, []);
    assert.deepEqual(config, shippedUi());
    assert.equal(shippedUi().theme.look, undefined);
  });

  it('compares colour spellings', () => {
    assert.equal(canonicalColour('rgb(0, 53, 87)'), '#003557');
    assert.equal(canonicalColour(' #003557 '), '#003557');
    assert.equal(canonicalColour('#4F46E5'), '#4f46e5');
    assert.equal(canonicalColour('#FFF'), '#ffffff');
    assert.equal(canonicalColour('rgba(0,53,87,1)'), '#003557');
    assert.equal(canonicalColour('Navy'), 'navy');
    // Space syntax, with and without an alpha of 1.
    assert.equal(canonicalColour('rgb(0 53 87)'), '#003557');
    assert.equal(canonicalColour(' rgb( 0  53 87 / 100% ) '), '#003557');
    assert.equal(canonicalColour('rgb(0 53 87 / 1)'), '#003557');
    assert.equal(canonicalColour('hsl(210,  50%, 40%)'), 'hsl(210,50%,40%)');
    assert.equal(canonicalColour(undefined), '');
  });
});

describe('row 1: stock theme values', () => {
  it('removes them, so the IntraFind look supplies its own', () => {
    const { config, actions } = migrateUiToIntrafindLook(releaseUi());
    assert.deepEqual(config.theme, {});
    assert.equal(config.theme.look, undefined);
    assert.equal(actions.length, 12);
    assert.ok(actions.every(action => action.type === 'removed-stock'));
    assert.ok(types(actions).includes('removed-stock theme.darkMode.backgroundColor'));
  });

  it('treats another spelling of a stock value as stock', () => {
    const { config } = migrateUiToIntrafindLook({
      theme: { primaryColor: '#4F46E5', darkMode: { textColor: '#F5F5F5' } }
    });
    assert.deepEqual(config.theme, {});
  });

  it('leaves everything outside the theme as it is', () => {
    const before = releaseUi();
    const { config } = migrateUiToIntrafindLook(before);
    const { theme: _ignored, ...rest } = config;
    const { theme: _before, ...restBefore } = before;
    assert.deepEqual(rest, restBefore);
  });
});

describe('row 2: theme colours an admin changed', () => {
  it('keeps them, light and dark', () => {
    const ui = releaseUi();
    ui.theme.primaryColor = '#e30613';
    ui.theme.textMutedColor = '#555555';
    ui.theme.darkMode.backgroundColor = '#000000';
    const { config, actions } = migrateUiToIntrafindLook(ui);
    assert.deepEqual(config.theme, {
      primaryColor: '#e30613',
      textMutedColor: '#555555',
      darkMode: { backgroundColor: '#000000' }
    });
    assert.deepEqual(
      actions.filter(action => action.type === 'kept-custom').map(action => action.path),
      ['theme.primaryColor', 'theme.textMutedColor', 'theme.darkMode.backgroundColor']
    );
  });

  it('keeps the keys it does not know (cssVariables, imported, look)', () => {
    const theme = {
      cssVariables: { 'if-focus': '#000000' },
      imported: { source: 'ifinder-file', tokens: { '--if-primary': '#0060a0' } },
      look: 'classic'
    };
    assert.deepEqual(migrateUiToIntrafindLook({ theme }).config.theme, theme);
  });
});

describe('row 3: a changed header colour', () => {
  it('becomes the primary colour while that is still stock', () => {
    const ui = releaseUi();
    ui.header.defaultColor = 'rgb(227, 6, 19)';
    const { config, actions } = migrateUiToIntrafindLook(ui);
    assert.equal(config.theme.primaryColor, '#e30613');
    assert.equal(config.header.defaultColor, 'rgb(227, 6, 19)');
    assert.deepEqual(actions.at(-1), {
      type: 'header-to-primary',
      path: 'theme.primaryColor',
      value: '#e30613'
    });
  });

  it('keeps a colour that is not hex or rgb() as written', () => {
    const { config } = migrateUiToIntrafindLook({ header: { defaultColor: ' darkred ' } });
    assert.equal(config.theme.primaryColor, 'darkred');
  });

  it('recognises the stock navy in space syntax', () => {
    const { config } = migrateUiToIntrafindLook({ header: { defaultColor: 'rgb(0 53 87)' } });
    assert.equal(config.theme?.primaryColor, undefined);
  });

  it('copies only a colour that is safe to write into the theme', () => {
    for (const colour of ['var(--brand)', 'linear-gradient(red, blue)', 'red;x:y', 'inherit']) {
      const { config, actions } = migrateUiToIntrafindLook({ header: { defaultColor: colour } });
      assert.equal(config.theme?.primaryColor, undefined, colour);
      assert.deepEqual(actions, [{ type: 'skipped-header-colour', path: 'header.defaultColor' }]);
    }
  });

  it('keeps a header colour equal to the stock primary through ih-primary', () => {
    const ui = releaseUi();
    ui.header.defaultColor = '#4F46E5';
    const first = migrateUiToIntrafindLook(ui);
    assert.equal(first.config.theme.primaryColor, undefined);
    assert.deepEqual(first.config.theme.cssVariables, { 'ih-primary': '#4f46e5' });
    assert.deepEqual(first.actions.at(-1), {
      type: 'header-to-css-variable',
      path: 'theme.cssVariables.ih-primary',
      value: '#4f46e5'
    });
    const second = migrateUiToIntrafindLook(first.config);
    assert.deepEqual(second.config, first.config);
    assert.deepEqual(second.actions, []);
  });

  it('does not replace a primary colour the admin changed', () => {
    const ui = releaseUi();
    ui.header.defaultColor = '#e30613';
    ui.theme.primaryColor = '#0060a0';
    const { config, actions } = migrateUiToIntrafindLook(ui);
    assert.equal(config.theme.primaryColor, '#0060a0');
    assert.ok(!actions.some(action => action.type === 'header-to-primary'));
  });

  it('ignores the stock header colour in any spelling', () => {
    for (const colour of [STOCK_HEADER_COLOR, '#003557', 'rgb(0,53,87)', undefined, '']) {
      const { config } = migrateUiToIntrafindLook({ header: { defaultColor: colour } });
      assert.equal(config.theme?.primaryColor, undefined, String(colour));
    }
  });
});

describe('row 4: custom CSS', () => {
  it('keeps the CSS and starts the install on Classic', () => {
    const ui = releaseUi();
    ui.customStyles = { css: '.app-card { border-radius: 0; }' };
    const { config, actions } = migrateUiToIntrafindLook(ui);
    assert.equal(config.customStyles.css, '.app-card { border-radius: 0; }');
    assert.equal(config.theme.look, 'classic');
    assert.equal(config.theme.lookSetBy, 'migration');
    assert.deepEqual(actions.at(-1), {
      type: 'look-classic',
      path: 'theme.look',
      value: 'classic'
    });
  });

  it('keeps a look an admin chose (nightly and demo installs could choose IntraFind)', () => {
    for (const look of ['intrafind', 'classic']) {
      const { config, actions } = migrateUiToIntrafindLook({
        theme: { look },
        customStyles: { css: 'body { color: red; }' }
      });
      assert.deepEqual(config.theme, { look });
      assert.deepEqual(actions, []);
    }
  });

  it('keeps the Classic indigo: a changed header colour does not become the primary', () => {
    const ui = releaseUi();
    ui.header.defaultColor = '#e30613';
    ui.customStyles = { css: '.x { color: red; }' };
    const { config, actions } = migrateUiToIntrafindLook(ui);
    assert.equal(config.theme.look, 'classic');
    assert.equal(config.theme.primaryColor, undefined);
    assert.equal(config.theme.cssVariables?.['ih-primary'], undefined);
    assert.equal(config.header.defaultColor, '#e30613');
    assert.ok(!actions.some(action => action.type.startsWith('header-to')));
    // A second run reads the look it wrote and still leaves the primary alone.
    const second = migrateUiToIntrafindLook(config);
    assert.equal(second.config.theme.primaryColor, undefined);
  });

  it('treats an unknown look as unset', () => {
    const { config } = migrateUiToIntrafindLook({
      theme: { look: 'neon' },
      customStyles: { css: 'body { color: red; }' }
    });
    assert.deepEqual(config.theme, { look: 'classic', lookSetBy: 'migration' });
  });

  it('leaves the look unset for empty or whitespace-only CSS', () => {
    for (const css of ['', '   \n', undefined]) {
      const { config } = migrateUiToIntrafindLook({ customStyles: { css } });
      assert.equal(config.theme?.look, undefined);
    }
  });

  it('leaves the look unset for CSS that only holds comments', () => {
    for (const css of ['/* todo */', '  /* a */\n/* b */  ', '/* unclosed', '/**/']) {
      assert.equal(hasCustomCss(css), false, css);
      const { config, actions } = migrateUiToIntrafindLook({ customStyles: { css } });
      assert.equal(config.theme?.look, undefined, css);
      assert.equal(config.customStyles.css, css);
      assert.deepEqual(actions, []);
    }
  });

  it('counts CSS with a comment and a rule as custom CSS', () => {
    for (const css of ['/* brand */ header { color: red; }', 'a { color: red; } /* end */']) {
      assert.equal(hasCustomCss(css), true, css);
      const { config } = migrateUiToIntrafindLook({ customStyles: { css } });
      assert.deepEqual(config.theme, { look: 'classic', lookSetBy: 'migration' });
    }
  });
});

describe('row 5: nothing customised', () => {
  it('leaves the look unset, which means IntraFind', () => {
    const { config } = migrateUiToIntrafindLook(releaseUi());
    assert.equal(Object.hasOwn(config.theme, 'look'), false);
  });

  it('keeps a shipped look value as it is', () => {
    const { config, actions } = migrateUiToIntrafindLook({ theme: { look: 'intrafind' } });
    assert.deepEqual(config.theme, { look: 'intrafind' });
    assert.deepEqual(actions, []);
  });
});

describe('idempotence and purity', () => {
  const everything = () => {
    const ui = releaseUi();
    Object.assign(ui.theme, {
      primaryColor: '#0060a0',
      primaryDark: '#004a7c',
      accentColor: '#ff9900',
      backgroundColor: '#fafafa',
      surfaceColor: '#fefefe',
      textColor: '#111111',
      textMutedColor: '#555555',
      cssVariables: { 'if-focus': '#000000' }
    });
    Object.assign(ui.theme.darkMode, {
      primaryColor: '#3399ff',
      backgroundColor: '#000000',
      surfaceColor: '#101010',
      textColor: '#eeeeee',
      textMutedColor: '#aaaaaa'
    });
    ui.header.defaultColor = '#e30613';
    ui.customStyles = { css: '.x { color: red; }' };
    return ui;
  };

  it('keeps every customisation of a fully customised ui.json', () => {
    const before = everything();
    const { config, actions } = migrateUiToIntrafindLook(before);
    const { look, lookSetBy, ...theme } = config.theme;
    assert.equal(look, 'classic');
    assert.equal(lookSetBy, 'migration');
    assert.deepEqual(theme, before.theme);
    assert.equal(config.header.defaultColor, '#e30613');
    assert.deepEqual([...new Set(actions.map(action => action.type))].sort(), [
      'kept-custom',
      'look-classic'
    ]);
  });

  it('gives the same result on a second run, with nothing left to change', () => {
    const headerIsStockPrimary = releaseUi();
    headerIsStockPrimary.header.defaultColor = 'rgb(79 70 229)';
    for (const ui of [
      releaseUi(),
      everything(),
      headerIsStockPrimary,
      { header: { defaultColor: '#e30613' } },
      { header: { defaultColor: 'var(--brand)' } }
    ]) {
      const first = migrateUiToIntrafindLook(ui);
      const second = migrateUiToIntrafindLook(first.config);
      assert.deepEqual(second.config, first.config);
      // Only reports of what stays, never a change.
      assert.ok(
        second.actions.every(a => a.type === 'kept-custom' || a.type === 'skipped-header-colour'),
        JSON.stringify(second.actions)
      );
    }
  });

  it('does not change its input', () => {
    const ui = everything();
    const copy = structuredClone(ui);
    migrateUiToIntrafindLook(ui);
    assert.deepEqual(ui, copy);
  });

  it('returns anything that is not an object unchanged', () => {
    assert.deepEqual(migrateUiToIntrafindLook(null), { config: null, actions: [] });
    assert.deepEqual(migrateUiToIntrafindLook({}), { config: {}, actions: [] });
  });
});
