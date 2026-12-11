// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  ExclamationTriangleIcon,
  CheckCircleIcon,
  QuestionMarkCircleIcon
} from '@heroicons/react/24/outline';
import {
  formatContrastRatio,
  getThemeContrastChecks
} from '../../../../../shared/theme/themeContrast.js';
import { MIN_TEXT_CONTRAST } from '../../../../../shared/theme/contrast.js';

/**
 * Text contrast of the configured primary colour and of the text on the
 * surface colour (cards, menus, dialogs), in light and dark mode,
 * shown under the theme colours in the Style Editor.
 *
 * A pair below 4.5:1 gets an amber warning with text (not only colour); the
 * others are listed with their ratio. A pair whose colour format the
 * calculator cannot read (such as `color()`), or that a `cssVariables`
 * override sets by a `var()` reference, is listed as "Not checked". Ratios are
 * formatted by `formatContrastRatio`, so a failing ratio never rounds up to
 * look like the minimum. The colours and ratios come from
 * `shared/theme/themeContrast.js`, which follows the same "stock value means
 * not customised" rules as `/api/theme.css`.
 *
 * @param {Object} props
 * @param {Object} [props.theme] - `ui.json` `theme` as edited
 * @param {'classic'|'intrafind'} [props.look] - The draft look; its stock colours apply to unchanged values
 * @param {Function} props.t - Translation function
 * @returns {JSX.Element|null}
 */
function ThemeContrastChecks({ theme, look = 'classic', t }) {
  // Computed on every render: the Style Editor edits `theme` in place, so a
  // memo keyed on the object would miss changes (and the work is tiny).
  const checks = getThemeContrastChecks(theme, look);
  if (checks.length === 0) return null;

  /** The label of a check, e.g. "Light mode: white text on the primary colour". */
  const describe = check => {
    const mode =
      check.mode === 'dark'
        ? t('admin.ui.styles.contrast.modeDark', 'Dark mode')
        : t('admin.ui.styles.contrast.modeLight', 'Light mode');
    const pairs = {
      onPrimary: () => t('admin.ui.styles.contrast.onPrimary', 'white text on the primary colour'),
      primaryOnBackground: () =>
        t('admin.ui.styles.contrast.primaryOnBackground', 'primary-coloured text on the page'),
      textOnSurface: () =>
        t('admin.ui.styles.contrast.textOnSurface', 'text on cards, menus and dialogs')
    };
    const pair = pairs[check.id]();
    return t('admin.ui.styles.contrast.pair', '{{mode}}: {{pair}}', { mode, pair });
  };

  const failing = checks.filter(check => check.passes === false);

  return (
    <section
      aria-labelledby="theme-contrast-heading"
      className="border-t border-gray-200 dark:border-gray-700 pt-6"
    >
      <h4
        id="theme-contrast-heading"
        className="text-md font-medium text-gray-900 dark:text-gray-100 mb-2"
      >
        {t('admin.ui.styles.contrast.title', 'Text contrast')}
      </h4>
      <p className="text-xs text-gray-500 dark:text-gray-400 mb-4">
        {t(
          'admin.ui.styles.contrast.description',
          'Text needs a contrast of at least {{min}}:1 to be readable (WCAG AA). Light text in dark mode is derived from the primary colour; if it is too dark, set a lighter primary colour for dark mode.',
          { min: MIN_TEXT_CONTRAST }
        )}
      </p>

      {failing.length > 0 && (
        <div className="mb-4 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/30 p-4 text-sm text-amber-800 dark:text-amber-200">
          <p className="flex items-center gap-2 font-medium">
            <ExclamationTriangleIcon className="h-5 w-5 flex-none" aria-hidden="true" />
            {t('admin.ui.styles.contrast.warningTitle', 'Some text may be hard to read')}
          </p>
          <ul className="mt-2 list-disc pl-6 space-y-1">
            {failing.map(check => (
              <li key={`${check.mode}-${check.id}`}>
                {t(
                  'admin.ui.styles.contrast.tooLow',
                  '{{pair}} has a contrast of {{ratio}}:1, below {{min}}:1.',
                  {
                    pair: describe(check),
                    ratio: formatContrastRatio(check),
                    min: MIN_TEXT_CONTRAST
                  }
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="space-y-2">
        {checks.map(check => (
          <li
            key={`${check.mode}-${check.id}`}
            className="flex items-center gap-3 text-sm text-gray-700 dark:text-gray-300"
          >
            <span
              className="inline-flex h-7 min-w-12 items-center justify-center rounded-sm border border-gray-300 dark:border-gray-600 px-2 text-xs font-semibold"
              style={{ color: check.foreground, backgroundColor: check.background }}
              aria-hidden="true"
            >
              Aa
            </span>
            <span className="flex-1">{describe(check)}</span>
            <span className="font-mono tabular-nums">
              {check.ratio === null ? '–' : `${formatContrastRatio(check)}:1`}
            </span>
            {check.passes === null ? (
              <span className="inline-flex items-center gap-1 text-gray-600 dark:text-gray-400">
                <QuestionMarkCircleIcon className="h-4 w-4" aria-hidden="true" />
                {check.unchecked === 'reference'
                  ? t(
                      'admin.ui.styles.contrast.uncheckedReference',
                      'Not checked: this colour is set by a CSS variable reference'
                    )
                  : t(
                      'admin.ui.styles.contrast.unchecked',
                      'Not checked: this colour format cannot be measured'
                    )}
              </span>
            ) : check.passes ? (
              <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400">
                <CheckCircleIcon className="h-4 w-4" aria-hidden="true" />
                {t('admin.ui.styles.contrast.pass', 'Readable')}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
                <ExclamationTriangleIcon className="h-4 w-4" aria-hidden="true" />
                {t('admin.ui.styles.contrast.fail', 'Too low')}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export default ThemeContrastChecks;
