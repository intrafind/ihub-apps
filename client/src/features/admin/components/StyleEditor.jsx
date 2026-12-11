// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import ThemeContrastChecks from './ThemeContrastChecks';
import LookPicker, { LookPreview } from './LookPicker';
import IfinderThemeImport from './IfinderThemeImport';
import { useFeatureFlags } from '../../../shared/hooks/useFeatureFlags';
import { LOOK_FEATURE_ID } from '../../../../../shared/looks.js';
import {
  draftLook,
  inheritedColourFor,
  isClassicDefaultIgnored,
  withLook
} from '../utils/lookPreview';
import {
  isThemeColorVariable,
  isValidThemeColor,
  isValidThemeColorOverride
} from '../../../../../shared/theme/themeValidation.js';
import { getEffectiveThemeColors } from '../../../../../shared/theme/themeContrast.js';
import { generateThemeCSS } from '../../../../../shared/theme/themeCss.js';

/**
 * Whether a `cssVariables` entry overrides a theme colour (`ih-primary` …)
 * with a value that is no colour; the save refuses it, as the server does.
 * @param {string} name
 * @param {unknown} value
 * @returns {boolean}
 */
const isInvalidThemeColorVariable = (name, value) =>
  isThemeColorVariable(name) && !isValidThemeColorOverride(value);

/** `<input type="color">` takes only `#rrggbb`; other valid colours show black there. */
const toColorInputValue = color => {
  const value = String(color || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : '#000000';
};

function StyleEditor({ config, onUpdate, t }) {
  const [activeSection, setActiveSection] = useState('theme');
  // The look picker exists only while the internal switch is on; with it off
  // the editor and its preview stay as they were.
  const lookPickerEnabled = useFeatureFlags().isEnabled(LOOK_FEATURE_ID, false);
  const look = draftLook(config.theme);
  // The look the editor reflects: the draft one while the switch is on, else Classic.
  const activeLook = lookPickerEnabled ? look : 'classic';
  // Colour fields the admin changed in this session: they show what was typed,
  // not the colour of the look (utils/lookPreview.js, inheritedColourFor).
  const [editedFields, setEditedFields] = useState(() => new Set());
  const markEdited = field =>
    setEditedFields(prev => (prev.has(field) ? prev : new Set(prev).add(field)));
  /** The hint under a colour field: why it shows a colour the admin did not type. */
  const inheritedHint = source =>
    source === 'light'
      ? t('admin.ui.styles.look.fromLight', 'From the light mode colour')
      : t('admin.ui.styles.look.fromLook', 'From the IntraFind look');
  // Inline "add CSS variable" form (replaces two window.prompt() calls, CU-B24).
  const [newVariable, setNewVariable] = useState(null);
  const [newVariableError, setNewVariableError] = useState(null);

  // Handle theme color changes at the root theme level
  const handleThemeColorChange = (colorKey, color, isDarkMode = false) => {
    markEdited(isDarkMode ? `dark-${colorKey}` : colorKey);
    // Copy, never mutate: `config.theme` is shared with the saved baseline,
    // and an in-place change would hide the edit from the unsaved-changes check.
    const theme = { ...(config.theme || {}) };
    if (isDarkMode) {
      theme.darkMode = { ...(theme.darkMode || {}), [colorKey]: color };
    } else {
      theme[colorKey] = color;
    }
    onUpdate({ ...config, theme });
  };

  const handleCustomCssChange = css => {
    const updatedConfig = {
      ...config,
      customStyles: {
        ...config.customStyles,
        css: css
      }
    };
    onUpdate(updatedConfig);
  };

  const startAddingCssVariable = () => {
    setNewVariable({ name: '', value: '' });
    setNewVariableError(null);
  };

  const cancelAddingCssVariable = () => {
    setNewVariable(null);
    setNewVariableError(null);
  };

  /** The inline error of a theme-colour variable whose value is no colour. */
  const themeColorVariableError = name =>
    t(
      'admin.ui.styles.variableInvalidColor',
      '--{{name}} sets a theme colour, so its value must be a CSS colour or a var() reference, such as #e30613 or var(--brand).',
      { name }
    );

  /**
   * Adds the variable from the inline form. The name is entered without the
   * leading `--` (a typed `--` is stripped); both fields are required. A
   * variable that overrides a theme colour needs a colour value, as on save.
   */
  const addCssVariable = () => {
    const name = (newVariable?.name || '').trim().replace(/^--/, '');
    const value = (newVariable?.value || '').trim();
    if (!name || !value) {
      setNewVariableError(
        t('admin.ui.styles.addVariableRequired', 'Enter a name and a value for the variable.')
      );
      return;
    }
    if (isInvalidThemeColorVariable(name, value)) {
      setNewVariableError(themeColorVariableError(name));
      return;
    }

    const updatedConfig = {
      ...config,
      theme: {
        ...config.theme,
        cssVariables: {
          ...config.theme?.cssVariables,
          [name]: value
        }
      }
    };
    onUpdate(updatedConfig);
    setNewVariable(null);
    setNewVariableError(null);
  };

  const updateCssVariable = (name, value) => {
    const updatedConfig = {
      ...config,
      theme: {
        ...config.theme,
        cssVariables: {
          ...config.theme?.cssVariables,
          [name]: value
        }
      }
    };
    onUpdate(updatedConfig);
  };

  const removeCssVariable = name => {
    if (!config.theme?.cssVariables) return;
    const cssVariables = { ...config.theme.cssVariables };
    delete cssVariables[name];
    onUpdate({ ...config, theme: { ...config.theme, cssVariables } });
  };

  // Theme colors configuration with proper key mappings
  const themeColors = [
    {
      key: 'primaryColor',
      label: t('theme.primaryColor', 'Primary Color'),
      hint: t('theme.primaryColorHint', 'Main brand color used for buttons, links, and accents'),
      default: '#4f46e5'
    },
    {
      key: 'primaryDark',
      label: t('theme.primaryDark', 'Primary Dark'),
      hint: t('theme.primaryDarkHint', 'Darker variant for hover states and emphasis'),
      default: '#4338ca'
    },
    {
      key: 'accentColor',
      label: t('theme.accentColor', 'Accent Color'),
      hint: t('theme.accentColorHint', 'Secondary highlight color for success states and CTAs'),
      default: '#10b981'
    },
    {
      key: 'backgroundColor',
      label: t('theme.backgroundColor', 'Background Color'),
      hint: t('theme.backgroundColorHint', 'Page background color'),
      default: '#f5f7f8'
    },
    {
      key: 'surfaceColor',
      label: t('theme.surfaceColor', 'Surface Color'),
      hint: t('theme.surfaceColorHint', 'Card and panel background color'),
      default: '#ffffff'
    },
    {
      key: 'textColor',
      label: t('theme.textColor', 'Text Color'),
      hint: t('theme.textColorHint', 'Primary text color'),
      default: '#1a1a2e'
    },
    {
      key: 'textMutedColor',
      label: t('theme.textMutedColor', 'Muted Text Color'),
      hint: t('theme.textMutedColorHint', 'Secondary/helper text color'),
      default: '#6b7280'
    }
  ];

  // Dark mode specific colors
  const darkModeColors = [
    {
      key: 'primaryColor',
      label: t('theme.primaryColor', 'Primary Color'),
      default: '#4f46e5'
    },
    {
      key: 'backgroundColor',
      label: t('theme.backgroundColor', 'Background Color'),
      default: '#1a1a2e'
    },
    {
      key: 'surfaceColor',
      label: t('theme.surfaceColor', 'Surface Color'),
      default: '#16213e'
    },
    {
      key: 'textColor',
      label: t('theme.textColor', 'Text Color'),
      default: '#f5f5f5'
    },
    {
      key: 'textMutedColor',
      label: t('theme.textMutedColor', 'Muted Text Color'),
      default: '#a0a0a0'
    }
  ];

  const colorPresets = [
    '#4f46e5',
    '#7c3aed',
    '#db2777',
    '#dc2626',
    '#ea580c',
    '#d97706',
    '#ca8a04',
    '#65a30d',
    '#16a34a',
    '#059669',
    '#0891b2',
    '#0284c7',
    '#2563eb',
    '#4338ca',
    '#6366f1',
    '#8b5cf6',
    '#a855f7',
    '#c026d3',
    '#e11d48',
    '#f43f5e'
  ];

  // While the switch is off the server ignores an imported iFinder theme
  // (generateThemeCSS `importEnabled`), so the preview and checks do too.
  const appliedTheme = lookPickerEnabled ? config.theme : { ...config.theme, imported: undefined };

  // What the page shows: applied values, dark following light where the server does.
  const preview = getEffectiveThemeColors(appliedTheme, activeLook);

  // The CSS variables exactly as /api/theme.css serves them (real selectors,
  // sanitised names), or null when there are none.
  const hasCssVariables =
    Object.keys(config.theme?.cssVariables || {}).length > 0 ||
    Object.keys(config.theme?.darkMode?.cssVariables || {}).length > 0;
  const generatedVariablesCss = hasCssVariables
    ? generateThemeCSS({
        cssVariables: config.theme?.cssVariables,
        darkMode: { cssVariables: config.theme?.darkMode?.cssVariables }
      })
    : null;

  return (
    <div className="p-6">
      <h2 className="text-lg font-medium text-gray-900 dark:text-gray-100 mb-6">
        {t('admin.ui.styles.title', 'Style Configuration')}
      </h2>

      {/* Section Tabs */}
      <div className="border-b border-gray-200 dark:border-gray-700 mb-6">
        <nav
          className="flex space-x-8"
          aria-label={t('admin.ui.styles.sectionsLabel', 'Style sections')}
        >
          {[
            { id: 'theme', label: t('theme.title', 'Theme & Appearance'), icon: '🎨' },
            { id: 'css', label: t('admin.ui.styles.customCss', 'Custom CSS'), icon: '⚙️' },
            {
              id: 'variables',
              label: t('admin.ui.styles.cssVariables', 'CSS Variables'),
              icon: '🔧'
            }
          ].map(section => (
            <button
              key={section.id}
              onClick={() => setActiveSection(section.id)}
              className={`py-2 px-1 border-b-2 font-medium text-sm flex items-center space-x-2 ${
                activeSection === section.id
                  ? 'border-indigo-500 text-indigo-600 dark:text-indigo-400'
                  : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:border-gray-300 dark:hover:border-gray-600'
              }`}
            >
              <span>{section.icon}</span>
              <span>{section.label}</span>
            </button>
          ))}
        </nav>
      </div>

      {/* Theme Colors Section */}
      {activeSection === 'theme' && (
        <div className="space-y-8">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {t('theme.description', 'Configure brand colors, dark mode, and visual appearance')}
          </p>

          {lookPickerEnabled && (
            <LookPicker
              value={look}
              onChange={next => onUpdate(withLook(config, next))}
              theme={config.theme}
              t={t}
            />
          )}

          {/* Import an iFinder theme (behind the same switch as the look picker) */}
          {lookPickerEnabled && (
            <IfinderThemeImport config={config} onUpdate={onUpdate} look={look} t={t} />
          )}

          {/* Light Mode Colors */}
          <div>
            <h4 className="text-md font-medium text-gray-900 dark:text-gray-100 mb-4">
              {t('admin.ui.styles.lightModeColors', 'Light Mode Colors')}
            </h4>
            {lookPickerEnabled && Object.keys(config.theme?.imported?.tokens || {}).length > 0 && (
              <p className="-mt-2 mb-4 text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                {t(
                  'admin.ui.styles.ifinderImport.coloursHint',
                  'Colours left at their shipped value use your imported iFinder colours. A colour you change here wins over the import.'
                )}
              </p>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {themeColors.map(({ key, label, hint, default: defaultColor }) => {
                // In the IntraFind look an unchanged colour shows the look's own
                // colour, not the shipped Classic value the file holds.
                const inherited = inheritedColourFor({
                  look: activeLook,
                  mode: 'light',
                  key,
                  theme: config.theme,
                  edited: editedFields.has(key)
                });
                const fromLook = inherited?.colour;
                const currentColor = fromLook ? '' : config.theme?.[key] || defaultColor;
                const ignored =
                  editedFields.has(key) &&
                  isClassicDefaultIgnored(activeLook, 'light', key, config.theme?.[key]);

                return (
                  <div key={key} className="space-y-2">
                    <label
                      htmlFor={`theme-color-${key}`}
                      className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      {label}
                    </label>
                    {hint && <p className="text-xs text-gray-500 dark:text-gray-400">{hint}</p>}

                    <div className="flex items-center space-x-3">
                      <input
                        type="color"
                        aria-label={t('admin.ui.styles.colorPicker', '{{name}} (color picker)', {
                          name: label
                        })}
                        value={toColorInputValue(fromLook || currentColor)}
                        onChange={e => handleThemeColorChange(key, e.target.value)}
                        className="w-10 h-10 rounded-md border-2 border-admin-control-border dark:border-admin-control-border-dark shadow-xs cursor-pointer"
                      />
                      <input
                        id={`theme-color-${key}`}
                        type="text"
                        aria-invalid={!isValidThemeColor(config.theme?.[key])}
                        value={currentColor}
                        onChange={e => handleThemeColorChange(key, e.target.value)}
                        className={`flex-1 px-3 py-2 border rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 font-mono text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 ${
                          !isValidThemeColor(config.theme?.[key])
                            ? 'border-red-500'
                            : 'border-admin-control-border dark:border-admin-control-border-dark'
                        }`}
                        placeholder={fromLook || defaultColor}
                        aria-describedby={
                          fromLook || ignored ? `theme-color-${key}-look` : undefined
                        }
                      />
                    </div>
                    {(fromLook || ignored) && (
                      <p
                        id={`theme-color-${key}-look`}
                        className="text-xs text-admin-fg-muted dark:text-admin-fg-muted-dark"
                      >
                        {fromLook
                          ? inheritedHint(inherited.source)
                          : t(
                              'admin.ui.styles.look.classicDefaultIgnored',
                              'This is the Classic default colour. The IntraFind look shows its own colour instead.'
                            )}
                      </p>
                    )}
                    {!isValidThemeColor(config.theme?.[key]) && (
                      <p className="text-xs text-red-500 dark:text-red-400 mt-1">
                        {t('theme.colorInvalid', 'Please enter a valid CSS colour (e.g., #4f46e5)')}
                      </p>
                    )}

                    {/* Color Presets */}
                    <div className="flex flex-wrap gap-1 mt-2">
                      {colorPresets.map(color => (
                        <button
                          key={color}
                          type="button"
                          aria-label={color}
                          onClick={() => handleThemeColorChange(key, color)}
                          className="w-6 h-6 rounded-sm border border-gray-300 dark:border-gray-600 hover:scale-110 transition-transform"
                          style={{ backgroundColor: color }}
                          title={color}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Dark Mode Colors */}
          <div className="border-t border-gray-200 dark:border-gray-700 pt-6">
            <h4 className="text-md font-medium text-gray-900 dark:text-gray-100 mb-2">
              {t('theme.darkModeSection', 'Dark Mode Colors')}
            </h4>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-4">
              {t(
                'theme.darkModeSectionHint',
                'Override colors for dark mode. Leave empty to use light mode values.'
              )}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {darkModeColors.map(({ key, label, default: defaultColor }) => {
                const inherited = inheritedColourFor({
                  look: activeLook,
                  mode: 'dark',
                  key,
                  theme: config.theme,
                  edited: editedFields.has(`dark-${key}`)
                });
                const fromLook = inherited?.colour;
                const currentColor = fromLook ? '' : config.theme?.darkMode?.[key] || '';
                const ignored =
                  editedFields.has(`dark-${key}`) &&
                  isClassicDefaultIgnored(activeLook, 'dark', key, config.theme?.darkMode?.[key]);

                return (
                  <div key={`dark-${key}`} className="space-y-2">
                    <label
                      htmlFor={`theme-color-dark-${key}`}
                      className="block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      {label}
                    </label>

                    <div className="flex items-center space-x-3">
                      <input
                        type="color"
                        aria-label={t('admin.ui.styles.colorPicker', '{{name}} (color picker)', {
                          name: label
                        })}
                        value={toColorInputValue(fromLook || currentColor || defaultColor)}
                        onChange={e => handleThemeColorChange(key, e.target.value, true)}
                        className="w-10 h-10 rounded-md border-2 border-admin-control-border dark:border-admin-control-border-dark shadow-xs cursor-pointer"
                      />
                      <input
                        id={`theme-color-dark-${key}`}
                        type="text"
                        aria-invalid={!isValidThemeColor(config.theme?.darkMode?.[key])}
                        value={currentColor}
                        onChange={e => handleThemeColorChange(key, e.target.value, true)}
                        className={`flex-1 px-3 py-2 border rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 font-mono text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 ${
                          !isValidThemeColor(config.theme?.darkMode?.[key])
                            ? 'border-red-500'
                            : 'border-admin-control-border dark:border-admin-control-border-dark'
                        }`}
                        placeholder={fromLook || defaultColor}
                        aria-describedby={
                          fromLook || ignored ? `theme-color-dark-${key}-look` : undefined
                        }
                      />
                    </div>
                    {(fromLook || ignored) && (
                      <p
                        id={`theme-color-dark-${key}-look`}
                        className="text-xs text-admin-fg-muted dark:text-admin-fg-muted-dark"
                      >
                        {fromLook
                          ? inheritedHint(inherited.source)
                          : t(
                              'admin.ui.styles.look.classicDefaultIgnored',
                              'This is the Classic default colour. The IntraFind look shows its own colour instead.'
                            )}
                      </p>
                    )}
                    {!isValidThemeColor(config.theme?.darkMode?.[key]) && (
                      <p className="text-xs text-red-500 dark:text-red-400 mt-1">
                        {t('theme.colorInvalid', 'Please enter a valid CSS colour (e.g., #4f46e5)')}
                      </p>
                    )}

                    {/* Color Presets */}
                    <div className="flex flex-wrap gap-1 mt-2">
                      {colorPresets.map(color => (
                        <button
                          key={color}
                          type="button"
                          aria-label={color}
                          onClick={() => handleThemeColorChange(key, color, true)}
                          className="w-6 h-6 rounded-sm border border-gray-300 dark:border-gray-600 hover:scale-110 transition-transform"
                          style={{ backgroundColor: color }}
                          title={color}
                        />
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Contrast of the primary colour, light and dark */}
          <ThemeContrastChecks theme={appliedTheme} look={activeLook} t={t} />

          {/* Theme Preview: the colours the screen shows, by the server's rules */}
          <div className="border-t border-gray-200 dark:border-gray-700 pt-6">
            <h4 className="text-md font-medium text-gray-900 dark:text-gray-100 mb-4">
              {t('theme.preview', 'Preview')}
            </h4>
            {lookPickerEnabled ? (
              <LookPreview look={look} theme={config.theme} t={t} />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Light Mode Preview */}
                <div
                  className="p-4 rounded-lg shadow-xs border"
                  style={{
                    backgroundColor: preview.light.surfaceColor,
                    color: preview.light.textColor
                  }}
                >
                  <p className="text-xs font-medium mb-3 opacity-60">
                    {t('admin.ui.styles.preview.lightMode', 'Light Mode')}
                  </p>
                  <div
                    className="px-4 py-2 rounded-md text-white text-sm font-medium mb-2 text-center"
                    style={{ backgroundColor: preview.light.primaryColor }}
                  >
                    {t('admin.ui.styles.preview.primaryButton', 'Primary Button')}
                  </div>
                  <div
                    className="px-4 py-2 rounded-md text-white text-sm font-medium mb-3 text-center"
                    style={{ backgroundColor: preview.light.accentColor }}
                  >
                    {t('admin.ui.styles.preview.accentButton', 'Accent Button')}
                  </div>
                  <p className="text-sm" style={{ color: preview.light.textMutedColor }}>
                    {t('admin.ui.styles.preview.mutedText', 'This is muted text.')}
                  </p>
                </div>

                {/* Dark Mode Preview */}
                <div
                  className="p-4 rounded-lg shadow-xs border"
                  style={{
                    backgroundColor: preview.dark.surfaceColor,
                    color: preview.dark.textColor
                  }}
                >
                  <p className="text-xs font-medium mb-3 opacity-60">
                    {t('admin.ui.styles.preview.darkMode', 'Dark Mode')}
                  </p>
                  <div
                    className="px-4 py-2 rounded-md text-white text-sm font-medium mb-2 text-center"
                    style={{
                      backgroundColor: preview.dark.primaryColor
                    }}
                  >
                    {t('admin.ui.styles.preview.primaryButton', 'Primary Button')}
                  </div>
                  <div
                    className="px-4 py-2 rounded-md text-white text-sm font-medium mb-3 text-center"
                    style={{
                      backgroundColor:
                        config.theme?.darkMode?.accentColor || preview.light.accentColor
                    }}
                  >
                    {t('admin.ui.styles.preview.accentButton', 'Accent Button')}
                  </div>
                  <p
                    className="text-sm"
                    style={{
                      color: preview.dark.textMutedColor
                    }}
                  >
                    {t('admin.ui.styles.preview.mutedText', 'This is muted text.')}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Custom CSS Section */}
      {activeSection === 'css' && (
        <div className="space-y-4">
          <div className="flex items-start justify-between">
            <div>
              <h4 className="text-md font-medium text-gray-900 dark:text-gray-100">
                {t('admin.ui.styles.customCssTitle', 'Custom CSS')}
              </h4>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {t(
                  'admin.ui.styles.customCssDescription',
                  'Add custom CSS that will be injected into the page head.'
                )}
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <textarea
              value={config.customStyles?.css || ''}
              onChange={e => handleCustomCssChange(e.target.value)}
              placeholder={`/* Enter your custom CSS here */
.custom-header {
  background: linear-gradient(45deg, #4f46e5, #7c3aed);
}

.custom-button {
  border-radius: 8px;
  box-shadow: 0 4px 6px rgba(0, 0, 0, 0.1);
}`}
              rows={15}
              className="w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md shadow-xs focus:outline-hidden focus:ring-indigo-500 focus:border-indigo-500 font-mono text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
            />

            <div className="bg-yellow-50 border border-yellow-200 rounded-md p-4">
              <div className="flex">
                <div className="shrink-0">
                  <svg className="h-5 w-5 text-yellow-400" viewBox="0 0 20 20" fill="currentColor">
                    <path
                      fillRule="evenodd"
                      d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z"
                      clipRule="evenodd"
                    />
                  </svg>
                </div>
                <div className="ml-3">
                  <h3 className="text-sm font-medium text-yellow-800">
                    {t('admin.ui.styles.warning', 'Warning')}
                  </h3>
                  <div className="mt-2 text-sm text-yellow-700">
                    <p>
                      {t(
                        'admin.ui.styles.cssWarning',
                        'Custom CSS can affect the entire application. Test changes carefully and always backup your configuration before making significant changes.'
                      )}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CSS Variables Section */}
      {activeSection === 'variables' && (
        <div className="space-y-4">
          <div className="flex items-start justify-between">
            <div>
              <h4 className="text-md font-medium text-gray-900 dark:text-gray-100">
                {t('admin.ui.styles.cssVariablesTitle', 'CSS Variables')}
              </h4>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {t(
                  'admin.ui.styles.cssVariablesDescription',
                  'Define CSS custom properties that can be used in your custom CSS.'
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={startAddingCssVariable}
              disabled={Boolean(newVariable)}
              className="px-3 py-2 bg-indigo-600 text-white text-sm rounded-md hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500 disabled:opacity-50"
            >
              {t('admin.ui.styles.addVariable', 'Add Variable')}
            </button>
          </div>

          {newVariable && (
            <div
              className="p-3 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800"
              data-testid="add-css-variable-form"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="new-css-variable-name"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    {t('admin.ui.styles.variableName', 'Name (without --)')}
                  </label>
                  <input
                    id="new-css-variable-name"
                    type="text"
                    // The form opens on an explicit click; focus belongs in it.
                    // eslint-disable-next-line jsx-a11y/no-autofocus
                    autoFocus
                    value={newVariable.name}
                    onChange={e => setNewVariable(prev => ({ ...prev, name: e.target.value }))}
                    aria-invalid={newVariableError ? 'true' : undefined}
                    aria-describedby={newVariableError ? 'new-css-variable-error' : undefined}
                    className="w-full px-3 py-1 border border-admin-control-border dark:border-admin-control-border-dark rounded-sm text-sm font-mono bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                  />
                </div>
                <div>
                  <label
                    htmlFor="new-css-variable-value"
                    className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                  >
                    {t('admin.ui.styles.variableValue', 'Value')}
                  </label>
                  <input
                    id="new-css-variable-value"
                    type="text"
                    value={newVariable.value}
                    onChange={e => setNewVariable(prev => ({ ...prev, value: e.target.value }))}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCssVariable();
                      }
                    }}
                    aria-invalid={newVariableError ? 'true' : undefined}
                    aria-describedby={newVariableError ? 'new-css-variable-error' : undefined}
                    className="w-full px-3 py-1 border border-admin-control-border dark:border-admin-control-border-dark rounded-sm text-sm font-mono bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                  />
                </div>
              </div>
              {newVariableError && (
                <p
                  id="new-css-variable-error"
                  role="alert"
                  className="mt-2 text-sm text-red-700 dark:text-red-300"
                >
                  {newVariableError}
                </p>
              )}
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={cancelAddingCssVariable}
                  className="px-3 py-1.5 border border-gray-300 dark:border-gray-600 rounded-md text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700"
                >
                  {t('common.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={addCssVariable}
                  className="px-3 py-1.5 bg-indigo-600 text-white text-sm rounded-md hover:bg-indigo-700 focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                >
                  {t('admin.ui.styles.addVariableConfirm', 'Add variable')}
                </button>
              </div>
            </div>
          )}

          <div className="space-y-3">
            {config.theme?.cssVariables ? (
              Object.entries(config.theme.cssVariables).map(([name, value], index) => {
                const invalid = isInvalidThemeColorVariable(name, value);
                const errorId = `css-variable-error-${index}`;
                return (
                  <div key={name} className="p-3 bg-gray-50 dark:bg-gray-800 rounded-md">
                    <div className="flex items-center space-x-3">
                      <code className="text-sm font-mono text-gray-900 dark:text-gray-100">
                        --{name}:
                      </code>
                      <input
                        type="text"
                        value={value}
                        onChange={e => updateCssVariable(name, e.target.value)}
                        aria-label={`--${name}`}
                        aria-invalid={invalid ? 'true' : undefined}
                        aria-describedby={invalid ? errorId : undefined}
                        className={`flex-1 px-3 py-1 border rounded-sm text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 ${
                          invalid
                            ? 'border-red-500'
                            : 'border-admin-control-border dark:border-admin-control-border-dark'
                        }`}
                      />
                      <button
                        onClick={() => removeCssVariable(name)}
                        className="text-red-600 hover:text-red-800 p-1"
                        title={t('admin.ui.remove', 'Remove')}
                      >
                        <svg
                          className="h-4 w-4"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                            d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
                          />
                        </svg>
                      </button>
                    </div>
                    {invalid && (
                      <p id={errorId} className="text-xs text-red-500 dark:text-red-400 mt-1">
                        {themeColorVariableError(name)}
                      </p>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="text-center py-8 text-gray-500 dark:text-gray-400">
                <p>{t('admin.ui.styles.noVariables', 'No CSS variables defined')}</p>
                <p className="text-sm">
                  {t('admin.ui.styles.addFirstVariable', 'Click "Add Variable" to get started')}
                </p>
              </div>
            )}
          </div>

          {generatedVariablesCss && (
            <div className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-md">
              <h5 className="text-sm font-medium text-blue-900 mb-2">
                {t('admin.ui.styles.generatedCss', 'Generated CSS')}
              </h5>
              <pre className="text-xs text-blue-800 whitespace-pre-wrap font-mono">
                {generatedVariablesCss}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default StyleEditor;
