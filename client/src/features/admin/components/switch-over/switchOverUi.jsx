// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Badge from '../../../../shared/components/Badge';
import { useAuth } from '../../../../shared/contexts/AuthContext';
import useFeatureFlags from '../../../../shared/hooks/useFeatureFlags';
import { getAdminApiErrorMessage } from '../../../../api/adminApi';
import { UPLOAD_LIMITS } from '../../../../api/switchOversAdminApi';
import { requestTooLargeBy } from '../../../../api/utils/apiErrors';
import { isFullAdmin } from '../../utils/adminAccess';
import { CALLOUT_CLASS } from '../formStyles';

/** What the pages of the switch-over share (`/admin/switch-over`). */

export const SWITCH_OVER_PATH = '/admin/switch-over';

/** The page of a switch-over, or of something below it. */
export const switchOverHref = (id, below = '') =>
  `${SWITCH_OVER_PATH}/${encodeURIComponent(id)}${below}`;

export const comparisonHref = (id, comparisonId) =>
  switchOverHref(id, `/comparisons/${encodeURIComponent(comparisonId)}`);

/** Most serious first: the order in which the pages show them. */
export const OUTCOMES = ['lost', 'manual', 'changed', 'moved', 'info'];

export const OUTCOME_TONES = {
  lost: 'danger',
  manual: 'warning',
  changed: 'info',
  moved: 'success',
  info: 'neutral'
};

const STATE_TONES = {
  running: 'info',
  done: 'success',
  failed: 'danger',
  interrupted: 'warning'
};

/** Whether an import or a comparison is waiting or running. */
export const isActive = job => job?.state === 'queued' || job?.state === 'running';

export const formatDate = (iso, language) =>
  new Date(iso).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });

export function StateBadge({ state }) {
  const { t } = useTranslation();
  return <Badge tone={STATE_TONES[state]}>{t(`admin.switchOver.state.${state}`)}</Badge>;
}

/**
 * The `lang` of a text that is not in the language of the UI, for a screen reader; `undefined`
 * when it is, or when nobody knows.
 */
export function langOf(textLanguage, uiLanguage) {
  const base = language => language?.toLowerCase().split('-')[0];
  return textLanguage && base(textLanguage) !== base(uiLanguage) ? textLanguage : undefined;
}

/** Assistants without a name exist in exports; they still need a label. */
export const assistantName = (assistant, t) =>
  assistant?.name?.trim() || t('admin.switchOver.noName');

const PART_PATHS = {
  app: '/admin/apps/',
  project: '/admin/projects/',
  integration: '/admin/integrations/'
};

/** The parts of `imported.stillThere` and of `earlier`: what an import made before. */
export const partsOf = ({ projectIds = [], integrationIds = [] } = {}) => [
  ...projectIds.map(id => ({ type: 'project', id })),
  ...integrationIds.map(id => ({ type: 'integration', id }))
];

/**
 * Apps, projects and connections by name, each a link to its admin page.
 *
 * @param {{parts: {type: 'app'|'project'|'integration', id: string}[]}} props
 */
export function PartLinks({ parts }) {
  const { t } = useTranslation();
  return (
    <ul className="mt-1 list-disc space-y-0.5 pl-5 wrap-anywhere">
      {parts.map(({ type, id }) => (
        <li key={`${type}:${id}`}>
          {t(`admin.switchOver.part.${type}`)}{' '}
          <Link
            to={`${PART_PATHS[type]}${encodeURIComponent(id)}`}
            className="font-medium underline underline-offset-2"
          >
            {id}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * A failed request in words. The texts of the server are English, so in other
 * languages the translated text of the code comes first and what the server
 * says about this very case follows it.
 */
export function switchOverError(error, t, language = 'en') {
  const data = error?.response?.data;
  // The upload arrived, but reading it took more memory or time than there is for one.
  if (
    data?.code === 'SWITCH_OVER_TOO_LARGE' &&
    ['memory', 'timeout'].includes(data.details?.reason)
  ) {
    return t('admin.switchOver.errors.tooDemanding');
  }
  // The upload arrived, but what it holds is too much to read.
  if (data?.code === 'SWITCH_OVER_TOO_LARGE' && data.details?.reason === 'tooLarge') {
    return t('admin.switchOver.errors.tooMuch');
  }
  const tooLarge = requestTooLargeBy(error);
  if (tooLarge === 'proxy') return t('admin.switchOver.errors.proxyLimit');
  if (tooLarge === 'server' || data?.code === 'SWITCH_OVER_TOO_LARGE') {
    return t('admin.switchOver.errors.tooLarge', {
      size: UPLOAD_LIMITS.bytes / 1024 / 1024,
      files: UPLOAD_LIMITS.files
    });
  }
  const reason = data?.code === 'SWITCH_OVER_STATE' && data.details?.reason;
  if (reason) {
    const text = t(`admin.switchOver.errors.${reason}`, { defaultValue: '' });
    if (text) return text;
  }
  const detail = getAdminApiErrorMessage(error);
  if (language.startsWith('en') || !data?.code) return detail;
  const translated = t(`apiErrors.${data.code}`, { defaultValue: '' });
  if (!translated) return detail;
  return ['SWITCH_OVER_EXPORT_INVALID', 'VALIDATION_FAILED'].includes(data.code)
    ? `${translated} (${detail})`
    : translated;
}

/**
 * Something the server knows, read again while it is still changing. Only the
 * newest answer counts: a slow "running" never replaces a "done", or what
 * `replace` put there after it was asked for.
 *
 * @param {() => Promise<object>} read - Stable (`useCallback`)
 * @param {(data: object) => boolean} isChanging - Whether to read again soon; stable
 * @returns {{data: object|null, error: Error|null, reload: () => Promise<void>,
 *   replace: (data: object) => void}}
 */
export function useLiveData(read, isChanging) {
  const [state, setState] = useState({ data: null, error: null, reads: 0 });
  const newestRef = useRef(0);

  const reload = useCallback(async () => {
    const request = ++newestRef.current;
    try {
      const data = await read();
      if (request === newestRef.current) {
        setState(({ reads }) => ({ data, error: null, reads: reads + 1 }));
      }
    } catch (error) {
      if (request === newestRef.current) {
        setState(({ data, reads }) => ({ data, error, reads: reads + 1 }));
      }
    }
  }, [read]);

  const replace = useCallback(data => {
    newestRef.current += 1;
    setState(({ reads }) => ({ data, error: null, reads: reads + 1 }));
  }, []);

  useEffect(() => {
    setState({ data: null, error: null, reads: 0 });
    void reload();
    return () => {
      newestRef.current += 1;
    };
  }, [reload]);

  const { data, error, reads } = state;
  const again = Boolean(data) && isChanging(data);
  useEffect(() => {
    if (!again) return undefined;
    const timer = setTimeout(reload, error ? 5000 : 1500);
    return () => clearTimeout(timer);
  }, [again, error, reads, reload]);

  return { data, error, reload, replace };
}

/** The bar and the count of a waiting or running import or comparison. */
export function JobProgress({ job, label, text }) {
  const { t } = useTranslation();
  const { done, total } = job.progress;
  return (
    <div>
      <progress className="h-2 w-full" max={total || 1} value={done} aria-label={label} />
      <p className="mt-1 text-sm text-fg-muted">
        {job.cancelRequested
          ? t('admin.switchOver.stopping')
          : job.state === 'queued'
            ? t('admin.switchOver.queued')
            : text}
      </p>
    </div>
  );
}

/** Shows the page only while the feature is switched on, and else where to switch it on. */
export function SwitchOverGate({ children }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const enabled = useFeatureFlags().isEnabled('switchOver', false);
  if (enabled) return children;
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <h1 className="mb-4 text-2xl font-bold text-fg-strong">{t('admin.switchOver.title')}</h1>
      <div className={CALLOUT_CLASS.info}>
        <p>{t('admin.switchOver.off')}</p>
        {isFullAdmin(user) && (
          <Link to="/admin/features" className="mt-1 inline-block font-medium underline">
            {t('admin.switchOver.openFeatures')}
          </Link>
        )}
      </div>
    </div>
  );
}
