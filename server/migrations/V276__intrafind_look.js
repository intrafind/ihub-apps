// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V276 — "iHub 6": every install moves to the IntraFind look (#4229).
 *
 * The IntraFind look is the standard from this release on. This migration
 * moves `contents/config/ui.json` to it and keeps what an admin customised
 * (concepts/ifinder-design-alignment/README.md, "What the migration does with
 * existing installs"):
 *
 * | The install has…                    | The migration does |
 * |-------------------------------------|--------------------|
 * | stock theme values                  | removes them, so the look supplies its own |
 * | theme colours an admin changed      | keeps them; they now take effect |
 * | a changed `header.defaultColor`     | copies it into `theme.primaryColor` while that is still stock |
 * | custom CSS (`customStyles.css`, more than comments) | keeps it, and sets `theme.look` to `classic` |
 *
 * A missing `theme.look` means the IntraFind look. `theme.look: 'classic'`
 * set by an admin is kept.
 *
 * The rules live in `support/intrafindLookMigration.js`, a frozen snapshot that
 * imports nothing, so this migration stays reproducible when the theme code
 * changes later. `server/defaults/config/ui.json` holds the result of the same
 * function on the old defaults: its stock theme values are gone, so a new
 * install starts in the IntraFind look too.
 */

import { migrateUiToIntrafindLook } from './support/intrafindLookMigration.js';

export const version = '276';
export const description = 'intrafind_look';

const UI_FILE = 'config/ui.json';

/** Actions that only report what was left alone; they change nothing. */
const REPORT_ONLY = new Set(['kept-custom', 'skipped-header-colour']);

/**
 * One log line per action, so an admin can read in the start-up log what
 * happened to their theme.
 *
 * @param {import('./support/intrafindLookMigration.js').MigrationAction} action
 * @returns {string}
 */
function describeAction(action) {
  switch (action.type) {
    case 'removed-stock':
      return `Removed the stock value ${action.path}; the IntraFind look supplies it`;
    case 'kept-custom':
      return `Kept the customised ${action.path}; it now takes effect`;
    case 'header-to-primary':
      return `Copied header.defaultColor into ${action.path} (${action.value})`;
    case 'header-to-css-variable':
      return `Kept the header colour as ${action.path} (${action.value})`;
    case 'skipped-header-colour':
      return `Did not copy ${action.path}: it is not a plain colour`;
    case 'look-classic':
      return 'Custom CSS found: theme.look is now "classic". Switch to the IntraFind look under Admin → UI Customization → Theme & styles once the CSS is checked';
    default:
      return `${action.type} ${action.path}`;
  }
}

/** Runs only when the install has a ui.json. */
export async function precondition(ctx) {
  return ctx.fileExists(UI_FILE);
}

export async function up(ctx) {
  const ui = await ctx.readJson(UI_FILE);
  const { config, actions } = migrateUiToIntrafindLook(ui);

  for (const action of actions) ctx.log(describeAction(action));

  if (!actions.some(action => !REPORT_ONLY.has(action.type))) {
    ctx.log('ui.json needs no change for the IntraFind look');
    return;
  }

  await ctx.writeJson(UI_FILE, config);
  ctx.log(
    config.theme?.look === 'classic'
      ? 'ui.json stays on the Classic look'
      : 'ui.json now uses the IntraFind look'
  );
}
