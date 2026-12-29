// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../../shared/components/Icon';
import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { UPLOAD_LIMITS, uploadExport } from '../../../../api/switchOversAdminApi';
import { formatBytes } from '../../utils/systemResourcesFormat';
import { CALLOUT_CLASS, INPUT_CLASS, LABEL_CLASS, PRIMARY_BUTTON_CLASS } from '../formStyles';
import { switchOverError } from './switchOverUi';

const LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'nl', 'pl', 'pt'];
const PRODUCTS = ['customGpt', 'copilotStudio', 'langdock', 'openWebUi', 'libreChat'];

/** The name of a language in the language of the page. */
function languageName(code, uiLanguage) {
  try {
    return new Intl.DisplayNames([uiLanguage], { type: 'language' }).of(code);
  } catch {
    return code;
  }
}

/** Whether the server would refuse these files for their size or number. */
export const isTooLarge = files =>
  files.length > UPLOAD_LIMITS.files ||
  files.reduce((sum, file) => sum + file.size, 0) > UPLOAD_LIMITS.bytes;

/**
 * Upload an export. The limits are said before anything is chosen, and files
 * over them are refused here, not after a long upload.
 *
 * @param {Object} props
 * @param {(run: Object) => void} props.onUploaded - With the new switch-over
 */
export default function UploadForm({ onUploaded }) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const uiLanguage = i18n.language?.slice(0, 2) || 'en';
  const [files, setFiles] = useState([]);
  const [language, setLanguage] = useState(LANGUAGES.includes(uiLanguage) ? uiLanguage : 'en');
  const [share, setShare] = useState(null);
  const [error, setError] = useState(null);
  const busy = share !== null;
  const tooLarge = isTooLarge(files);
  const limits = { size: UPLOAD_LIMITS.bytes / 1024 / 1024, files: UPLOAD_LIMITS.files };

  const pick = event => {
    const chosen = [...event.target.files];
    setFiles(chosen);
    setError(null);
    if (isTooLarge(chosen)) announce(t('admin.switchOver.errors.tooLarge', limits));
  };

  const submit = async event => {
    event.preventDefault();
    if (files.length === 0 || tooLarge || busy) return;
    setShare(0);
    setError(null);
    try {
      onUploaded(await uploadExport({ files, language, onProgress: setShare }));
    } catch (failure) {
      const text = switchOverError(failure, t, i18n.language);
      setError(text);
      announce(text);
      setShare(null);
    }
  };

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="rounded-lg border border-line bg-surface p-4 sm:p-6"
    >
      <h2 id={`${id}-title`} className="text-lg font-semibold text-fg-strong">
        {t('admin.switchOver.upload.title')}
      </h2>
      <form
        onSubmit={submit}
        noValidate
        className="mt-4 space-y-4"
        data-testid="switch-over-upload"
      >
        <div>
          <label htmlFor={`${id}-files`} className={LABEL_CLASS}>
            {t('admin.switchOver.upload.files')}
          </label>
          <input
            id={`${id}-files`}
            type="file"
            multiple
            disabled={busy}
            onChange={pick}
            aria-invalid={tooLarge || undefined}
            aria-describedby={`${id}-limits${tooLarge ? ` ${id}-too-large` : ''}`}
            className="block w-full text-sm text-fg file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-solid file:border-line-control file:bg-control file:px-3 file:py-2 file:text-sm file:font-medium file:text-fg"
          />
          <p id={`${id}-limits`} className="mt-1 text-sm text-fg-muted">
            {t('admin.switchOver.upload.limits', limits)}
          </p>
          {tooLarge && (
            <p id={`${id}-too-large`} className="mt-1 text-sm text-danger-strong">
              {t('admin.switchOver.upload.chosenTooLarge', {
                count: files.length,
                size: formatBytes(files.reduce((sum, file) => sum + file.size, 0))
              })}
            </p>
          )}
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-fg-secondary focus-visible:outline-2 focus-visible:outline-focus">
            {t('admin.switchOver.upload.which')}
          </summary>
          <dl className="mt-2 space-y-2">
            {PRODUCTS.map(product => (
              <div key={product}>
                <dt className="font-medium text-fg">
                  {t(`admin.switchOver.upload.products.${product}.name`)}
                </dt>
                <dd className="text-fg-muted">
                  {t(`admin.switchOver.upload.products.${product}.files`)}
                </dd>
              </div>
            ))}
          </dl>
        </details>
        <div className="max-w-xs">
          <label htmlFor={`${id}-language`} className={LABEL_CLASS}>
            {t('admin.switchOver.upload.language')}
          </label>
          <select
            id={`${id}-language`}
            value={language}
            disabled={busy}
            onChange={event => setLanguage(event.target.value)}
            aria-describedby={`${id}-language-hint`}
            className={INPUT_CLASS}
          >
            {LANGUAGES.map(code => (
              <option key={code} value={code}>
                {languageName(code, uiLanguage)}
              </option>
            ))}
          </select>
          <p id={`${id}-language-hint`} className="mt-1 text-sm text-fg-muted">
            {t('admin.switchOver.upload.languageHint')}
          </p>
        </div>
        {error && <div className={CALLOUT_CLASS.danger}>{error}</div>}
        {busy && (
          <div>
            <progress
              className="h-2 w-full"
              max={1}
              value={share < 1 ? share : undefined}
              aria-label={t('admin.switchOver.upload.progress')}
            />
            <p className="mt-1 text-sm text-fg-muted">
              {share < 1
                ? t('admin.switchOver.upload.sending', { percent: Math.floor(share * 100) })
                : t('admin.switchOver.upload.reading')}
            </p>
          </div>
        )}
        <button
          type="submit"
          className={PRIMARY_BUTTON_CLASS}
          disabled={files.length === 0 || tooLarge || busy}
        >
          <Icon name="upload" size="sm" />
          {t('admin.switchOver.upload.submit')}
        </button>
        <p className="text-sm text-fg-muted">{t('admin.switchOver.upload.stored')}</p>
      </form>
    </section>
  );
}
