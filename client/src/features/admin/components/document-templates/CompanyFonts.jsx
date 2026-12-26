// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { deleteFont, fetchFonts, uploadFont } from '../../../../api/fontsAdminApi';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import AnnouncedError from '../../../../shared/components/AnnouncedError';
import ConfirmDialog from '../../../../shared/components/ConfirmDialog';
import Icon from '../../../../shared/components/Icon';
import {
  CALLOUT_CLASS,
  DANGER_BUTTON_CLASS,
  HELP_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../formStyles';

/** The fonts by family, in the order of the list. */
function familiesOf(fonts) {
  const families = new Map();
  for (const font of fonts) {
    families.set(font.family, [...(families.get(font.family) || []), font]);
  }
  return [...families];
}

/** What a font family lacks: a text in this style is written in a free font instead. */
function missingStyles(fonts, t) {
  const has = (isBold, isItalic) =>
    fonts.some(font => font.isBold === isBold && font.isItalic === isItalic);
  return [
    !has(false, false) && t('admin.fonts.styles.regular', 'regular'),
    !has(true, false) && t('admin.fonts.styles.bold', 'bold'),
    !has(false, true) && t('admin.fonts.styles.italic', 'italic'),
    !has(true, true) && t('admin.fonts.styles.boldItalic', 'bold italic')
  ].filter(Boolean);
}

/**
 * The fonts of the company, for translated PDF files: upload, list, delete.
 */
export default function CompanyFonts() {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const inputRef = useRef(null);
  const [fonts, setFonts] = useState(null);
  const [errors, setErrors] = useState([]);
  const [isBusy, setIsBusy] = useState(false);
  const [toDelete, setToDelete] = useState(null);

  const load = useCallback(async () => {
    try {
      setFonts(await fetchFonts());
    } catch (error) {
      setErrors([getAdminApiErrorMessage(error)]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async files => {
    setIsBusy(true);
    const failed = [];
    for (const file of files) {
      try {
        await uploadFont(file);
      } catch (error) {
        failed.push(`${file.name}: ${getAdminApiErrorMessage(error)}`);
      }
    }
    setErrors(failed);
    const count = files.length - failed.length;
    if (count) {
      announce(
        t('admin.fonts.uploaded', {
          count,
          defaultValue_one: '{{count}} font uploaded.',
          defaultValue_other: '{{count}} fonts uploaded.'
        })
      );
    }
    await load();
    setIsBusy(false);
  };

  const confirmDelete = async () => {
    const { id, family, style } = toDelete;
    setToDelete(null);
    try {
      await deleteFont(id);
      setErrors([]);
      announce(t('admin.fonts.deleted', '"{{name}}" deleted.', { name: `${family} ${style}` }));
    } catch (error) {
      setErrors([getAdminApiErrorMessage(error)]);
    }
    await load();
  };

  return (
    <section aria-labelledby="company-fonts" className="mt-10" data-testid="company-fonts">
      <div className="mb-4 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 id="company-fonts" className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            {t('admin.fonts.title', 'Company fonts')}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-gray-600 dark:text-gray-400">
            {t(
              'admin.fonts.subtitle',
              'A translated PDF file keeps its font when the font is uploaded here. Other fonts are replaced by a similar free one.'
            )}
          </p>
          <p className={`${HELP_CLASS} max-w-3xl`}>
            {t(
              'admin.fonts.help',
              'Files of the type .ttf or .otf, one for each style. Upload only fonts whose licence allows them on a server and inside PDF files.'
            )}
          </p>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept=".ttf,.otf"
          multiple
          className="hidden"
          aria-label={t('admin.fonts.upload', 'Upload fonts')}
          onChange={event => {
            const files = [...event.target.files];
            event.target.value = '';
            if (files.length) void upload(files);
          }}
        />
        <button
          type="button"
          className={`${SECONDARY_BUTTON_CLASS} shrink-0 self-start whitespace-nowrap`}
          disabled={isBusy}
          onClick={() => inputRef.current?.click()}
        >
          <Icon
            name={isBusy ? 'refresh' : 'upload'}
            size="sm"
            className={isBusy ? 'animate-spin' : ''}
          />
          {t('admin.fonts.upload', 'Upload fonts')}
        </button>
      </div>

      {errors.length > 0 && (
        <div className={`${CALLOUT_CLASS.danger} mb-4`}>
          {errors.map(error => (
            <AnnouncedError key={error} message={error} className="text-sm" />
          ))}
        </div>
      )}

      {fonts?.length === 0 && (
        <div className={CALLOUT_CLASS.info}>
          {t('admin.fonts.empty', 'No fonts yet. Translated PDF files use similar free fonts.')}
        </div>
      )}

      {fonts?.length > 0 && (
        <ul className="divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white dark:divide-gray-700 dark:border-gray-700 dark:bg-gray-800">
          {familiesOf(fonts).map(([family, styles]) => {
            const missing = missingStyles(styles, t);
            return (
              <li key={family} className="p-4">
                <p className="font-medium text-gray-900 dark:text-gray-100">{family}</p>
                {missing.length > 0 && (
                  <p className={HELP_CLASS}>
                    {t(
                      'admin.fonts.missing',
                      'Not uploaded: {{styles}}. A free font is used there.',
                      {
                        styles: missing.join(', ')
                      }
                    )}
                  </p>
                )}
                <ul className="mt-2 space-y-1">
                  {styles.map(font => (
                    <li key={font.id} className="flex items-center justify-between gap-3">
                      <span className="min-w-0 text-sm text-gray-700 dark:text-gray-300">
                        {font.style}{' '}
                        <span className="break-all font-mono text-xs text-gray-500 dark:text-gray-400">
                          {font.postscriptName}
                        </span>
                      </span>
                      <button
                        type="button"
                        className={DANGER_BUTTON_CLASS}
                        onClick={() => setToDelete(font)}
                        aria-label={t('admin.fonts.deleteNamed', 'Delete {{name}}', {
                          name: `${font.family} ${font.style}`
                        })}
                      >
                        <Icon name="trash" size="sm" />
                      </button>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        isOpen={toDelete !== null}
        title={t('admin.fonts.deleteTitle', 'Delete font')}
        message={t(
          'admin.fonts.deleteConfirm',
          'Delete "{{name}}"? New translations use a similar free font instead. Finished files keep it.',
          { name: toDelete ? `${toDelete.family} ${toDelete.style}` : '' }
        )}
        confirmLabel={t('common.delete', 'Delete')}
        denyLabel={t('common.cancel', 'Cancel')}
        danger
        onConfirm={confirmDelete}
        onDeny={() => setToDelete(null)}
      />
    </section>
  );
}
