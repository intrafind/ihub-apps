// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import useRadioGroup from '../../../shared/hooks/useRadioGroup';
import { LOOK_SWATCH_TOKENS } from '../../../../../shared/looks.js';
import { LOOKS, previewThemeVariables } from '../utils/lookPreview';

/**
 * One strip of swatches in a look's own token values: primary, primary-subtle,
 * text, control border and an "Aa" in the look's font.
 *
 * @param {Object} props
 * @param {'intrafind'|'classic'} props.look
 * @param {'light'|'dark'} props.mode
 * @param {Object} props.theme - The draft `ui.json` `theme`, so the admin's colours show
 */
function LookStrip({ look, mode, theme }) {
  return (
    <span
      data-look={look}
      data-theme={mode === 'dark' ? 'dark' : undefined}
      className="flex items-center gap-1.5 px-2 py-1.5"
      style={{
        ...previewThemeVariables(theme, mode, look),
        backgroundColor: 'var(--if-bg)',
        color: 'var(--if-fg)',
        borderRadius: 'var(--if-radius-control)'
      }}
      aria-hidden="true"
    >
      {LOOK_SWATCH_TOKENS.map(token => (
        <span
          key={token}
          className="inline-block w-5 h-5 border"
          style={{
            backgroundColor: `var(${token})`,
            borderColor: 'var(--if-border)',
            borderRadius: 'var(--if-radius-control)'
          }}
        />
      ))}
      <span
        className="ml-auto text-base font-semibold"
        style={{ fontFamily: 'var(--if-font-sans)' }}
      >
        Aa
      </span>
    </span>
  );
}

/**
 * The look picker of Admin → UI Customization → Theme & styles: IntraFind or
 * Classic, as two radio cards with a light and a dark strip of each look's
 * colours.
 *
 * @param {Object} props
 * @param {'intrafind'|'classic'} props.value - The draft look
 * @param {(look: 'intrafind'|'classic') => void} props.onChange
 * @param {Object} props.theme - The draft `ui.json` `theme`
 * @param {boolean} [props.customCssHint=false] - Show the hint that the
 *   install stays on Classic because of its custom CSS
 *   (`suggestsIntrafindLook`, utils/lookPreview.js)
 * @param {() => void} [props.onShowCustomCss] - Opens the Custom CSS section
 * @param {Function} props.t - i18n translate
 * @returns {JSX.Element}
 */
export default function LookPicker({
  value,
  onChange,
  theme,
  customCssHint = false,
  onShowCustomCss,
  t
}) {
  const radio = useRadioGroup({ ids: LOOKS, selected: value, onSelect: onChange });
  const labels = {
    intrafind: {
      name: t('admin.ui.styles.look.intrafind', 'IntraFind'),
      hint: t('admin.ui.styles.look.intrafindHint', 'Colours, font and shapes of iFinder')
    },
    classic: {
      name: t('admin.ui.styles.look.classic', 'Classic'),
      hint: t('admin.ui.styles.look.classicHint', 'The look of earlier versions')
    }
  };

  return (
    <div>
      <h4
        id="look-picker-title"
        className="text-md font-medium text-admin-fg dark:text-admin-fg-dark mb-3"
      >
        {t('admin.ui.styles.look.title', 'Look')}
      </h4>
      <div
        role="radiogroup"
        aria-labelledby="look-picker-title"
        className="grid grid-cols-1 sm:grid-cols-2 gap-4"
      >
        {LOOKS.map(look => {
          const checked = value === look;
          return (
            <button
              key={look}
              type="button"
              {...radio(look)}
              data-testid={`look-option-${look}`}
              className={`text-left p-3 rounded-lg border-2 transition-colors ${
                checked
                  ? 'border-admin-accent dark:border-admin-accent-fg-dark bg-primary-subtle'
                  : 'border-admin-control-border dark:border-admin-control-border-dark hover:bg-admin-hover dark:hover:bg-admin-hover-dark'
              }`}
            >
              <span className="flex items-start justify-between gap-2">
                <span>
                  <span className="block text-sm font-semibold text-admin-fg dark:text-admin-fg-dark">
                    {labels[look].name}
                  </span>
                  <span className="block text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark mt-0.5">
                    {labels[look].hint}
                  </span>
                </span>
                <span
                  className={`mt-0.5 w-4 h-4 flex-none rounded-full border-2 ${
                    checked
                      ? 'border-admin-accent dark:border-admin-accent-fg-dark bg-admin-accent dark:bg-admin-accent-fg-dark shadow-[inset_0_0_0_2px_white] dark:shadow-[inset_0_0_0_2px_var(--color-gray-900)]'
                      : 'border-admin-control-border dark:border-admin-control-border-dark'
                  }`}
                  aria-hidden="true"
                />
              </span>
              <span className="mt-3 block space-y-1.5 rounded-md overflow-hidden">
                <LookStrip look={look} mode="light" theme={theme} />
                <LookStrip look={look} mode="dark" theme={theme} />
              </span>
            </button>
          );
        })}
      </div>
      {customCssHint && (
        <div
          role="note"
          data-testid="look-custom-css-hint"
          className="mt-3 rounded-md border border-line bg-info-subtle p-3 text-sm text-fg"
        >
          <p>
            {t(
              'admin.ui.styles.look.customCssHint',
              'This install stays on the Classic look because it has custom CSS, which was written for Classic. Check your custom CSS in the IntraFind look, then choose IntraFind and save.'
            )}
          </p>
          {onShowCustomCss && (
            <button
              type="button"
              onClick={onShowCustomCss}
              className="mt-2 font-medium text-link underline hover:no-underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus rounded-sm"
            >
              {t('admin.ui.styles.look.customCssShow', 'Show custom CSS')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The theme preview while the look picker is on: a light and a dark box in the
 * draft look, with the draft colours, so the admin sees the result before saving.
 *
 * @param {Object} props
 * @param {'intrafind'|'classic'} props.look - The draft look
 * @param {Object} props.theme - The draft `ui.json` `theme`
 * @param {Function} props.t - i18n translate
 * @returns {JSX.Element}
 */
export function LookPreview({ look, theme, t }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="look-preview">
      {['light', 'dark'].map(mode => (
        <div
          key={mode}
          data-look={look}
          data-theme={mode === 'dark' ? 'dark' : undefined}
          className="p-4 border"
          style={{
            ...previewThemeVariables(theme, mode, look),
            backgroundColor: 'var(--if-surface)',
            color: 'var(--if-fg)',
            borderColor: 'var(--if-border)',
            borderRadius: 'var(--if-radius-card)',
            boxShadow:
              'var(--if-shadow-sm, 0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1))',
            fontFamily: 'var(--if-font-sans)'
          }}
        >
          <p className="text-xs font-medium mb-3" style={{ color: 'var(--if-fg-muted)' }}>
            {mode === 'dark'
              ? t('admin.ui.styles.preview.darkMode', 'Dark Mode')
              : t('admin.ui.styles.preview.lightMode', 'Light Mode')}
          </p>
          <div
            className="px-4 py-2 text-sm font-medium mb-2 text-center"
            style={{
              backgroundColor: 'var(--if-primary)',
              color: 'var(--if-on-primary)',
              borderRadius: 'var(--if-radius-control)'
            }}
          >
            {t('admin.ui.styles.preview.primaryButton', 'Primary Button')}
          </div>
          <div
            className="px-4 py-2 text-sm font-medium mb-3 text-center"
            style={{
              backgroundColor: 'var(--if-secondary)',
              // IntraFind's dark secondary is light, so its label is dark.
              color:
                look === 'intrafind' && mode === 'dark' ? 'var(--if-bg)' : 'var(--if-on-primary)',
              borderRadius: 'var(--if-radius-control)'
            }}
          >
            {t('admin.ui.styles.preview.accentButton', 'Accent Button')}
          </div>
          <p className="text-sm" style={{ color: 'var(--if-fg-muted)' }}>
            {t('admin.ui.styles.preview.mutedText', 'This is muted text.')}
          </p>
        </div>
      ))}
    </div>
  );
}
