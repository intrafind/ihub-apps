// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// server/migrations/V274__brand_product_name_references.js
export const version = '274';
export const description = 'brand_product_name_references';

/**
 * The header brand ("iHub" + " Apps"), the logo's alt text, the title of the apps
 * list and the PWA short name of a fresh install are no longer fixed text in
 * `ui.json`. They refer to the translation keys `product.nameShort`,
 * `product.nameAdditive` and `product.name`, so an admin renames the product once
 * under Admin → Translations and every surface follows.
 *
 * Only the untouched shipped values are replaced. A text an admin wrote, and an
 * install that has none, stay as they are.
 */

const UI_FILE = 'config/ui.json';

/** [dot path, shipped text, reference] for the language maps of ui.json. */
const LOCALIZED = [
  ['header.titleLight', 'iHub', '$t(product.nameShort)'],
  ['header.titleBold', ' Apps', ' $t(product.nameAdditive)'],
  ['header.logo.alt', 'iHub Apps Logo', '$t(product.name) Logo'],
  ['appsList.title', 'iHub Apps', '$t(product.name)']
];

export async function precondition(ctx) {
  return await ctx.fileExists(UI_FILE);
}

function getParent(object, path) {
  const parts = path.split('.');
  const last = parts.pop();
  const parent = parts.reduce(
    (node, part) => (node && typeof node === 'object' ? node[part] : undefined),
    object
  );
  return { parent, last };
}

/** True when `value` is a language map whose every text is `shipped`. */
function isShipped(value, shipped) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const languages = Object.keys(value);
  return languages.length > 0 && languages.every(language => value[language] === shipped);
}

export async function up(ctx) {
  const ui = await ctx.readJson(UI_FILE);
  let changed = false;

  for (const [path, shipped, reference] of LOCALIZED) {
    const { parent, last } = getParent(ui, path);
    if (parent && isShipped(parent[last], shipped)) {
      parent[last] = Object.fromEntries(
        Object.keys(parent[last]).map(language => [language, reference])
      );
      changed = true;
    } else {
      ctx.log(`${path} was changed or removed — skipping`);
    }
  }

  if (ui?.pwa?.shortName === 'iHub') {
    ui.pwa.shortName = '$t(product.nameShort)';
    changed = true;
  } else {
    ctx.log('pwa.shortName was changed or removed — skipping');
  }

  if (!changed) return;
  await ctx.writeJson(UI_FILE, ui);
  ctx.log('Header brand, logo text, apps list title and PWA short name refer to product.name');
}
