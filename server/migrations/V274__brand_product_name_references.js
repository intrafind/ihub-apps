// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// server/migrations/V274__brand_product_name_references.js
export const version = '274';
export const description = 'brand_product_name_references';

/**
 * The product name of a fresh install is no longer fixed text in the config. The
 * texts refer to the translation keys `product.name`, `product.nameShort` and
 * `product.nameAdditive`, so an admin renames the product once under
 * Admin → Localization and every surface follows:
 *
 * - `ui.json`: the header brand ("iHub" + " Apps"), the logo's alt text, the title
 *   of the apps list and the PWA short name.
 * - `platform.json`: the display names of the Outlook add-in, the browser extension
 *   and the Nextcloud embed, the name and description of the Copilot agent, and the
 *   text of the PDF watermark.
 *
 * Only the untouched shipped values are replaced. A text an admin wrote, and an
 * install that has none, stay as they are.
 */

const UI_FILE = 'config/ui.json';
const PLATFORM_FILE = 'config/platform.json';

const NAME = '$t(product.name)';
const SHORT = '$t(product.nameShort)';
const SHIPPED_NAME = 'iHub Apps';
const SHIPPED_COPILOT_DESCRIPTION =
  "Use your organization's iHub apps — assistants, writing aids and knowledge search — right in Microsoft 365 Copilot.";

/** [dot path, shipped text, reference] for the language maps of each file. */
const LOCALIZED = {
  [UI_FILE]: [
    ['header.titleLight', 'iHub', SHORT],
    ['header.titleBold', ' Apps', ' $t(product.nameAdditive)'],
    ['header.logo.alt', 'iHub Apps Logo', NAME],
    ['appsList.title', SHIPPED_NAME, NAME]
  ],
  [PLATFORM_FILE]: [
    ['officeIntegration.displayName', SHIPPED_NAME, NAME],
    ['browserExtension.displayName', SHIPPED_NAME, NAME],
    ['nextcloudEmbed.displayName', SHIPPED_NAME, NAME]
  ]
};

/** [dot path, shipped text, reference] for the plain strings of each file. */
const PLAIN = {
  [UI_FILE]: [['pwa.shortName', 'iHub', SHORT]],
  [PLATFORM_FILE]: [
    ['pdfExport.watermark.text', SHIPPED_NAME, NAME],
    ['copilotAgent.name', SHIPPED_NAME, NAME],
    [
      'copilotAgent.description',
      SHIPPED_COPILOT_DESCRIPTION,
      SHIPPED_COPILOT_DESCRIPTION.replace('iHub', SHORT)
    ]
  ]
};

export async function precondition(ctx) {
  return (await ctx.fileExists(UI_FILE)) || (await ctx.fileExists(PLATFORM_FILE));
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

async function migrateFile(ctx, file) {
  if (!(await ctx.fileExists(file))) return;
  const config = await ctx.readJson(file);
  let changed = false;

  for (const [path, shipped, reference] of LOCALIZED[file]) {
    const { parent, last } = getParent(config, path);
    if (parent && isShipped(parent[last], shipped)) {
      parent[last] = Object.fromEntries(
        Object.keys(parent[last]).map(language => [language, reference])
      );
      changed = true;
    } else {
      ctx.log(`${path} was changed or removed — skipping`);
    }
  }

  for (const [path, shipped, reference] of PLAIN[file]) {
    const { parent, last } = getParent(config, path);
    if (parent && parent[last] === shipped) {
      parent[last] = reference;
      changed = true;
    } else {
      ctx.log(`${path} was changed or removed — skipping`);
    }
  }

  if (!changed) return;
  await ctx.writeJson(file, config);
  ctx.log(`${file}: the shipped product name texts refer to the translation keys`);
}

export async function up(ctx) {
  await migrateFile(ctx, UI_FILE);
  await migrateFile(ctx, PLATFORM_FILE);
}
