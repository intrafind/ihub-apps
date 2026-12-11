// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { IMPORTED_TOKEN_KINDS } from '../../../../../shared/theme/ifinderTokens.js';
import { isSyncedTheme } from '../../../../../shared/theme/ifinderThemeSync.js';
import { previewThemeVariables } from '../utils/lookPreview';
import {
  MAX_THEME_FILE_BYTES,
  THEME_FILE_ACCEPT,
  checkThemeFile,
  prepareIfinderImport,
  themeColoursOverridingImport,
  withImportedTheme,
  withoutImportedTheme
} from '../utils/ifinderImport';

/** The label key of each `theme.*` colour, as the colour fields above use them. */
const THEME_COLOUR_LABELS = {
  primaryColor: ['theme.primaryColor', 'Primary Color'],
  primaryDark: ['theme.primaryDark', 'Primary Dark'],
  accentColor: ['theme.accentColor', 'Accent Color'],
  backgroundColor: ['theme.backgroundColor', 'Background Color'],
  surfaceColor: ['theme.surfaceColor', 'Surface Color'],
  textColor: ['theme.textColor', 'Text Color'],
  textMutedColor: ['theme.textMutedColor', 'Muted Text Color']
};

/** English fallbacks of the reasons a token is skipped (`…ifinderImport.reason.<code>`). */
const REASON_FALLBACKS = {
  'too-many': 'Too many values',
  'unknown-key': 'Not a token iHub uses',
  'not-text': 'Empty value',
  'too-long': 'Longer than 128 characters',
  forbidden: 'Contains url(), braces, a semicolon or other CSS that is not allowed',
  'invalid-colour': 'Not a valid colour',
  'invalid-length': 'Not a valid length',
  'font-not-allowed': 'A font iHub does not allow',
  unresolved: 'Refers to a value the file does not define',
  unmeasurable: 'Not a colour iHub can check for contrast (use hex, rgb() or hsl(), fully opaque)',
  contrast: 'Too little contrast',
  'read-failed': 'The file could not be read'
};

/** English fallbacks of the contrast pairs (`…ifinderImport.pair.<pair>`). */
const PAIR_FALLBACKS = {
  'text-on-bg': 'Body text on the page',
  'text-on-surface': 'Body text on cards and panels',
  'text-on-subtle': 'Body text on grey panels',
  'strong-on-bg': 'Headings on the page',
  'muted-on-bg': 'Secondary text on the page',
  'placeholder-on-bg': 'Placeholder text on the page',
  'on-primary': 'White text on the primary colour',
  'on-primary-hover': 'White text on the hover colour',
  'on-primary-pressed': 'White text on the pressed colour',
  'primary-fg-on-bg': 'Primary-coloured text on the page',
  'primary-fg-on-subtle': 'Primary-coloured text on the light tint',
  'text-on-primary-subtle': 'Body text on the light tint',
  'link-on-bg': 'Links on the page',
  'link-visited-on-bg': 'Visited links on the page',
  'success-on-bg': 'Success text on the page',
  'success-on-tint': 'Success text on its tint',
  'info-on-bg': 'Information text on the page',
  'info-on-tint': 'Information text on its tint',
  'warning-on-bg': 'Warning text on the page',
  'warning-on-tint': 'Warning text on its tint',
  'danger-on-bg': 'Error text on the page',
  'danger-on-tint': 'Error text on its tint',
  'focus-on-bg': 'Focus ring on the page',
  'control-border-on-bg': 'Field borders on the page'
};

/**
 * One valid value: a swatch (colours), the iHub token, the iFinder token and
 * the value; a value the contrast guard dropped is struck through and marked.
 * @param {{ entry: {key: string, token: string, value: string, dropped: boolean}, droppedLabel: string }} props
 */
function AcceptedRow({ entry, droppedLabel }) {
  const kind = IMPORTED_TOKEN_KINDS[entry.token];
  return (
    <li className="flex items-center gap-3 py-1.5 text-sm">
      {kind === 'colour' ? (
        <span
          className="inline-block h-6 w-6 flex-none rounded-sm border border-admin-control-border dark:border-admin-control-border-dark"
          style={{ backgroundColor: entry.value }}
          aria-hidden="true"
        />
      ) : (
        <span
          className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-sm border border-admin-control-border dark:border-admin-control-border-dark text-xs text-admin-fg-body dark:text-admin-fg-body-dark"
          style={kind === 'font' ? { fontFamily: entry.value } : { borderRadius: entry.value }}
          aria-hidden="true"
        >
          Aa
        </span>
      )}
      <span className="min-w-0 flex-1">
        <code className="block truncate font-mono text-xs text-admin-fg dark:text-admin-fg-dark">
          {entry.token}
        </code>
        <code className="block truncate font-mono text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
          {entry.key}
        </code>
        {entry.dropped && <span className="block text-xs text-warning">{droppedLabel}</span>}
      </span>
      <code
        className={`max-w-[45%] truncate font-mono text-xs text-admin-fg-body dark:text-admin-fg-body-dark ${
          entry.dropped ? 'line-through' : ''
        }`}
      >
        {entry.value}
      </code>
    </li>
  );
}

/**
 * A light-mode preview of the imported tokens over the draft look, in a box of
 * its own: the tokens go in as inline custom properties, so the page around it
 * does not change.
 *
 * @param {{ look: string, theme: Object, t: Function }} props
 */
function ImportPreview({ look, theme, t }) {
  return (
    <div
      data-look={look}
      data-testid="ifinder-import-preview"
      className="p-4 border space-y-3"
      style={{
        ...previewThemeVariables(theme, 'light'),
        backgroundColor: 'var(--if-bg)',
        color: 'var(--if-fg)',
        borderColor: 'var(--if-border)',
        borderRadius: 'var(--if-radius-card)',
        fontFamily: 'var(--if-font-sans)'
      }}
    >
      <p className="text-base font-semibold" style={{ color: 'var(--if-fg-strong)' }}>
        {t('admin.ui.styles.ifinderImport.previewHeading', 'Your iFinder colours in iHub')}
      </p>
      <p
        className="ml-auto max-w-[80%] px-4 py-2 text-sm"
        style={{
          backgroundColor: 'var(--if-primary-subtle)',
          color: 'var(--if-fg)',
          borderRadius: '16px 16px 4px 16px'
        }}
      >
        {t('admin.ui.styles.ifinderImport.previewQuestion', 'Which contracts end this year?')}
      </p>
      <p className="text-sm">
        {t(
          'admin.ui.styles.ifinderImport.previewAnswer',
          'Three contracts end this year. The details are in the cited documents.'
        )}{' '}
        <span
          className="px-1.5 py-0.5 text-xs font-medium"
          style={{
            backgroundColor: 'var(--if-primary-subtle)',
            color: 'var(--if-primary-fg)',
            borderRadius: '4px'
          }}
        >
          {t('admin.ui.styles.ifinderImport.previewCitation', 'Source 1')}
        </span>
      </p>
      <p className="text-sm" style={{ color: 'var(--if-fg-muted)' }}>
        {t('admin.ui.styles.preview.mutedText', 'This is muted text.')}{' '}
        <span className="underline" style={{ color: 'var(--if-link)' }}>
          {t('admin.ui.styles.ifinderImport.previewLink', 'A link')}
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <span
          className="px-3 py-1.5 text-sm"
          style={{
            border: '1px solid var(--if-border-control)',
            borderRadius: 'var(--if-radius-control)',
            color: 'var(--if-fg-subtle)',
            backgroundColor: 'var(--if-surface)'
          }}
        >
          {t('admin.ui.styles.ifinderImport.previewField', 'Ask a question')}
        </span>
        <span
          className="px-4 py-1.5 text-sm font-medium"
          style={{
            backgroundColor: 'var(--if-primary)',
            color: 'var(--if-on-primary)',
            borderRadius: 'var(--if-radius-control)'
          }}
        >
          {t('admin.ui.styles.preview.primaryButton', 'Primary Button')}
        </span>
        <span
          className="px-4 py-1.5 text-sm font-medium"
          style={{
            backgroundColor: 'var(--if-primary-hover)',
            color: 'var(--if-on-primary)',
            borderRadius: 'var(--if-radius-control)',
            outline: '2px solid var(--if-focus)',
            outlineOffset: '2px'
          }}
        >
          {t('admin.ui.styles.ifinderImport.previewFocused', 'Focused button')}
        </span>
      </div>
    </div>
  );
}

/**
 * "Import iFinder theme" in Admin → UI Customization → Theme & styles (#4222).
 *
 * The admin pastes or uploads an iFinder theme file (`custom-overrides.scss`
 * or a compiled `custom.css`, at most 512 KB). The editor lists the values it
 * takes, with swatches, the values it skips, with the reason, the contrast
 * pairs that keep iHub's own value, and a preview. **Apply** puts the tokens
 * into the draft configuration as `theme.imported`; the page's Save stores
 * them, and the server checks them again. **Remove import** takes them out.
 *
 * @param {Object} props
 * @param {Object} props.config - The draft `ui.json`
 * @param {(config: Object) => void} props.onUpdate - Replaces the draft
 * @param {'intrafind'|'classic'} props.look - The draft look
 * @param {Function} props.t - i18n translate
 * @returns {JSX.Element}
 */
export default function IfinderThemeImport({ config, onUpdate, look, t }) {
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  const [fileError, setFileError] = useState(null);
  // Where focus goes after Apply or Remove import unmount the focused button.
  const pendingFocusRef = useRef(null);
  const statusRef = useRef(null);
  const openButtonRef = useRef(null);

  // Synced values are shown by the iFinder sync next to this (IfinderThemeSync).
  const imported = isSyncedTheme(config.theme) ? null : config.theme?.imported;
  const importedCount = Object.keys(imported?.tokens || {}).length;
  const prefix = 'admin.ui.styles.ifinderImport';
  const announce = useAnnounce();

  /** The message of a file problem (`too-large`, `wrong-type`). */
  const fileErrorMessage = code =>
    ({
      'too-large': t(`${prefix}.fileTooLarge`, 'The file is larger than {{size}} KB.', {
        size: MAX_THEME_FILE_BYTES / 1024
      }),
      'wrong-type': t(`${prefix}.fileWrongType`, 'Choose a .scss or .css file.'),
      'read-failed': t(`${prefix}.reason.read-failed`, REASON_FALLBACKS['read-failed'])
    })[code];

  /** Shows a file problem and says it to a screen reader. */
  const showFileError = code => {
    setResult(null);
    setFileError(code);
    announce(fileErrorMessage(code));
  };

  const reset = () => {
    setText('');
    setResult(null);
    setFileError(null);
  };

  useEffect(() => {
    const focusTarget = pendingFocusRef.current;
    if (!focusTarget) return;
    pendingFocusRef.current = null;
    const target = focusTarget === 'status' ? statusRef.current : openButtonRef.current;
    (target || openButtonRef.current)?.focus();
  }, [importedCount, open]);

  const check = value => {
    const next = prepareIfinderImport(value);
    if (next.error) {
      showFileError(next.error);
      return;
    }
    setFileError(null);
    setResult(next);
    announce(
      next.accepted.length === 0
        ? t(
            `${prefix}.nothingFound`,
            'The file has no iFinder token iHub can use. Check that it contains --ifs-* values in a :root block.'
          )
        : `${t(`${prefix}.acceptedTitle`, 'Values iHub takes ({{count}})', {
            count: next.accepted.filter(entry => !entry.dropped).length
          })}. ${t(`${prefix}.skippedTitle`, 'Skipped values ({{count}})', {
            count: next.rejected.length
          })}.`
    );
  };

  const onFile = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const problem = checkThemeFile(file);
    if (problem) {
      showFileError(problem);
      return;
    }
    let content;
    try {
      content = await file.text();
    } catch {
      showFileError('read-failed');
      return;
    }
    setText(content);
    check(content);
  };

  const apply = () => {
    onUpdate(withImportedTheme(config, result.tokens));
    setOpen(false);
    reset();
    pendingFocusRef.current = 'status';
  };

  const remove = () => {
    onUpdate(withoutImportedTheme(config));
    pendingFocusRef.current = 'open';
  };

  const overriding = result ? themeColoursOverridingImport(config.theme, result.tokens) : [];
  const fileErrorText = fileError ? fileErrorMessage(fileError) : null;

  return (
    <section
      aria-labelledby={`${baseId}-title`}
      className="border-t border-admin-border dark:border-admin-border-dark pt-6"
      data-testid="ifinder-theme-import"
    >
      <h4
        id={`${baseId}-title`}
        className="text-md font-medium text-admin-fg dark:text-admin-fg-dark mb-2"
      >
        {t(`${prefix}.title`, 'Import iFinder theme')}
      </h4>
      <p className="text-sm text-admin-fg-secondary dark:text-admin-fg-secondary-dark mb-4">
        {t(
          `${prefix}.description`,
          'Take your iFinder colours into iHub. Paste or upload your iFinder theme file (custom-overrides.scss or the compiled custom.css). iHub reads only the --ifs-* design tokens and ignores everything else.'
        )}
      </p>

      {importedCount > 0 && (
        <div
          className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-admin-border dark:border-admin-border-dark bg-admin-inset dark:bg-admin-inset-dark p-3 text-sm text-admin-fg-body dark:text-admin-fg-body-dark"
          data-testid="ifinder-import-status"
          ref={statusRef}
          tabIndex={-1}
        >
          <span className="flex-1">
            {t(`${prefix}.status`, '{{count}} values imported from iFinder on {{date}}.', {
              count: importedCount,
              date: imported.importedAt ? new Date(imported.importedAt).toLocaleString() : '–'
            })}
          </span>
          <button
            type="button"
            onClick={remove}
            className="px-3 py-1.5 border border-admin-control-border dark:border-admin-control-border-dark rounded-md text-sm text-admin-fg-body dark:text-admin-fg-body-dark hover:bg-admin-hover-strong dark:hover:bg-admin-hover-strong-dark"
          >
            {t(`${prefix}.remove`, 'Remove import')}
          </button>
        </div>
      )}

      {!open ? (
        <button
          ref={openButtonRef}
          type="button"
          onClick={() => {
            setOpen(true);
          }}
          className="px-3 py-2 bg-admin-accent text-on-primary text-sm rounded-md hover:bg-admin-accent-hover focus:outline-hidden focus:ring-2 focus:ring-focus"
        >
          {importedCount > 0
            ? t(`${prefix}.openAgain`, 'Import another iFinder theme')
            : t(`${prefix}.open`, 'Import iFinder theme')}
        </button>
      ) : (
        <div className="space-y-4 rounded-md border border-admin-border dark:border-admin-border-dark p-4">
          <div>
            <label
              htmlFor={`${baseId}-text`}
              className="block text-sm font-medium text-admin-fg-body dark:text-admin-fg-body-dark mb-1"
            >
              {t(`${prefix}.pasteLabel`, 'Theme file content')}
            </label>
            <textarea
              id={`${baseId}-text`}
              value={text}
              onChange={e => {
                setText(e.target.value);
                setResult(null);
              }}
              rows={8}
              spellCheck={false}
              placeholder={':root {\n  --ifs-primary-color: hsla(205, 100%, 30%, 1);\n}'}
              className="w-full px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md shadow-xs focus:outline-hidden focus:ring-focus focus:border-focus font-mono text-xs bg-admin-surface dark:bg-admin-field-dark text-admin-fg dark:text-admin-fg-dark"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => check(text)}
              disabled={text.trim() === ''}
              className="px-3 py-2 bg-admin-accent text-on-primary text-sm rounded-md hover:bg-admin-accent-hover focus:outline-hidden focus:ring-2 focus:ring-focus disabled:opacity-50"
            >
              {t(`${prefix}.check`, 'Check values')}
            </button>
            <label className="px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md text-sm text-admin-fg-body dark:text-admin-fg-body-dark hover:bg-admin-hover dark:hover:bg-admin-hover-strong-dark cursor-pointer focus-within:ring-2 focus-within:ring-focus">
              {t(`${prefix}.upload`, 'Upload file')}
              <input
                type="file"
                accept={THEME_FILE_ACCEPT}
                onChange={onFile}
                className="sr-only"
                aria-invalid={fileError ? 'true' : undefined}
                aria-describedby={`${baseId}-upload-hint${fileError ? ` ${baseId}-file-error` : ''}`}
              />
            </label>
            <span
              id={`${baseId}-upload-hint`}
              className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark"
            >
              {t(`${prefix}.uploadHint`, '.scss or .css, at most {{size}} KB', {
                size: MAX_THEME_FILE_BYTES / 1024
              })}
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                reset();
              }}
              className="ml-auto px-3 py-2 border border-admin-control-border dark:border-admin-control-border-dark rounded-md text-sm text-admin-fg-body dark:text-admin-fg-body-dark hover:bg-admin-hover dark:hover:bg-admin-hover-strong-dark"
            >
              {t('common.cancel', 'Cancel')}
            </button>
          </div>
          {fileErrorText && (
            <p id={`${baseId}-file-error`} className="text-sm text-danger">
              {fileErrorText}
            </p>
          )}

          {result && (
            <div className="space-y-4" data-testid="ifinder-import-result">
              {result.accepted.length === 0 ? (
                <p className="text-sm text-admin-fg-body dark:text-admin-fg-body-dark">
                  {t(
                    `${prefix}.nothingFound`,
                    'The file has no iFinder token iHub can use. Check that it contains --ifs-* values in a :root block.'
                  )}
                </p>
              ) : (
                <div>
                  <h5 className="text-sm font-medium text-admin-fg dark:text-admin-fg-dark">
                    {t(`${prefix}.acceptedTitle`, 'Values iHub takes ({{count}})', {
                      count: result.accepted.filter(entry => !entry.dropped).length
                    })}
                  </h5>
                  <ul
                    aria-label={t(`${prefix}.acceptedTitle`, 'Values iHub takes ({{count}})', {
                      count: result.accepted.filter(entry => !entry.dropped).length
                    })}
                    className="mt-1 grid grid-cols-1 lg:grid-cols-2 gap-x-6 divide-y divide-admin-divider dark:divide-admin-divider-dark"
                  >
                    {result.accepted.map(entry => (
                      <AcceptedRow
                        key={entry.token}
                        entry={entry}
                        droppedLabel={t(
                          `${prefix}.droppedForContrast`,
                          'Not imported: too little contrast, iHub keeps its own value'
                        )}
                      />
                    ))}
                  </ul>
                  {result.ignored > 0 && (
                    <p className="mt-2 text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                      {t(
                        `${prefix}.ignored`,
                        '{{count}} other --ifs-* values in the file have no counterpart in iHub and are ignored.',
                        { count: result.ignored }
                      )}
                    </p>
                  )}
                </div>
              )}

              {result.rejected.length > 0 && (
                <div data-testid="ifinder-import-skipped">
                  <h5 className="text-sm font-medium text-admin-fg dark:text-admin-fg-dark">
                    {t(`${prefix}.skippedTitle`, 'Skipped values ({{count}})', {
                      count: result.rejected.length
                    })}
                  </h5>
                  <ul className="mt-1 space-y-1 text-sm">
                    {result.rejected.map(entry => (
                      <li
                        key={entry.key}
                        className="flex flex-wrap gap-x-3 text-admin-fg-body dark:text-admin-fg-body-dark"
                      >
                        <code className="font-mono text-xs">{entry.key}</code>
                        {entry.value !== undefined && (
                          <code className="font-mono text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark truncate max-w-xs">
                            {entry.value}
                          </code>
                        )}
                        <span className="text-xs text-danger">
                          {t(`${prefix}.reason.${entry.reason}`, REASON_FALLBACKS[entry.reason])}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {result.fallbacks.length > 0 && (
                <div
                  className="rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm text-warning"
                  data-testid="ifinder-import-contrast"
                >
                  <p className="flex items-center gap-2 font-medium">
                    <ExclamationTriangleIcon className="h-5 w-5 flex-none" aria-hidden="true" />
                    {t(
                      `${prefix}.contrastTitle`,
                      'Some colours would be hard to read. iHub keeps its own value for them.'
                    )}
                  </p>
                  <ul className="mt-2 list-disc pl-6 space-y-1">
                    {result.fallbacks.map(fallback => (
                      <li key={`${fallback.pair}-${fallback.token}`}>
                        {t(
                          `${prefix}.contrastPair`,
                          '{{pair}}: {{ratio}}:1, needs {{min}}:1. Not imported: {{token}}.',
                          {
                            pair: t(
                              `${prefix}.pair.${fallback.pair}`,
                              PAIR_FALLBACKS[fallback.pair]
                            ),
                            ratio: fallback.ratio === null ? '?' : fallback.ratio.toFixed(2),
                            min: fallback.minimum,
                            token: fallback.tokens.join(', ')
                          }
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {overriding.length > 0 && (
                <p className="text-sm text-admin-fg-body dark:text-admin-fg-body-dark">
                  {t(
                    `${prefix}.overridden`,
                    'Colours you set yourself stay and win over the import: {{names}}. Reset them under "Light Mode Colors" to use the imported values.',
                    {
                      names: overriding
                        .map(key => t(THEME_COLOUR_LABELS[key][0], THEME_COLOUR_LABELS[key][1]))
                        .join(', ')
                    }
                  )}
                </p>
              )}

              {Object.keys(result.tokens).length > 0 && (
                <>
                  <div>
                    <h5 className="text-sm font-medium text-admin-fg dark:text-admin-fg-dark mb-2">
                      {t(`${prefix}.previewTitle`, 'Preview (light mode)')}
                    </h5>
                    <ImportPreview
                      look={look}
                      theme={{
                        ...(config.theme || {}),
                        imported: { tokens: result.tokens }
                      }}
                      t={t}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={apply}
                      className="px-3 py-2 bg-admin-accent text-on-primary text-sm rounded-md hover:bg-admin-accent-hover focus:outline-hidden focus:ring-2 focus:ring-focus"
                    >
                      {t(`${prefix}.apply`, 'Apply')}
                    </button>
                    <span className="text-xs text-admin-fg-secondary dark:text-admin-fg-secondary-dark">
                      {t(
                        `${prefix}.applyHint`,
                        'Apply replaces an earlier import. Dark mode keeps its own colours, derived from your primary colour.'
                      )}
                    </span>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
