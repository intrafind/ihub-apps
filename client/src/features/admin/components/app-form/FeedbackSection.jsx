// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import { CHECKBOX_CLASS } from '../formStyles';
import useFamilyPatterns from '../../../../shared/hooks/useFamilyPatterns';

/**
 * FeedbackSection - per-app switch for the response feedback UI.
 *
 * Only ever reads/writes `app.features.feedback`. Absent means enabled, so
 * switching it back on drops the key instead of writing `true` — an app then
 * simply follows the platform-wide `feedback` feature flag, which still has to
 * be on for the rating to appear at all.
 *
 * With the iAssistant patterns (internal switch `features.intrafindLook`) it
 * also offers `app.features.feedbackStyle`: thumbs (the default, so the key
 * is dropped) or stars.
 */
function FeedbackSection({ app, onChange }) {
  const { t } = useTranslation();
  const enabled = app.features?.feedback !== false;
  const family = useFamilyPatterns();
  const style = app.features?.feedbackStyle === 'stars' ? 'stars' : 'thumbs';

  const handleStyleChange = next => {
    const features = { ...app.features };
    if (next === 'stars') features.feedbackStyle = 'stars';
    else delete features.feedbackStyle;
    onChange({ ...app, features });
  };

  const handleChange = checked => {
    const features = { ...app.features };
    if (checked) {
      delete features.feedback;
    } else {
      features.feedback = false;
    }
    onChange({ ...app, features });
  };

  return (
    <div className="bg-white dark:bg-gray-800 shadow-sm px-4 py-5 sm:rounded-lg sm:p-6">
      <div className="md:form-cols:grid md:form-cols:grid-cols-3 md:form-cols:gap-6">
        <div className="md:form-cols:col-span-1">
          <h3 className="text-lg font-medium leading-6 text-gray-900 dark:text-gray-100">
            {t('admin.apps.edit.feedback', 'Response Feedback')}
          </h3>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            {t(
              'admin.apps.edit.feedbackDesc',
              'Let users rate this app’s responses with stars and an optional comment'
            )}
          </p>
        </div>
        <div className="mt-5 md:form-cols:col-span-2 md:form-cols:mt-0">
          <div className="space-y-4">
            <div className="flex items-center">
              <input
                id="app-enable-feedback"
                type="checkbox"
                checked={enabled}
                onChange={e => handleChange(e.target.checked)}
                className={CHECKBOX_CLASS}
              />
              <label
                htmlFor="app-enable-feedback"
                className="ml-2 block text-sm text-gray-900 dark:text-gray-100"
              >
                {t('admin.apps.edit.enableFeedback', 'Enable response feedback')}
              </label>
            </div>
            {family && enabled && (
              <div>
                <label htmlFor="app-feedback-style" className="block text-sm font-medium text-fg">
                  {t('admin.apps.edit.feedbackStyle', 'Rating')}
                </label>
                <select
                  id="app-feedback-style"
                  value={style}
                  onChange={e => handleStyleChange(e.target.value)}
                  aria-describedby="app-feedback-style-help"
                  className="mt-1 block w-full max-w-xs rounded-control border border-line-control bg-surface px-3 py-2 text-sm text-fg focus:border-focus focus:outline-hidden focus:ring-2 focus:ring-focus"
                >
                  <option value="thumbs">
                    {t('admin.apps.edit.feedbackStyleThumbs', 'Thumbs up and down')}
                  </option>
                  <option value="stars">
                    {t('admin.apps.edit.feedbackStyleStars', 'Five stars')}
                  </option>
                </select>
                <p id="app-feedback-style-help" className="mt-1 text-xs text-fg-muted">
                  {t(
                    'admin.apps.edit.feedbackStyleHelp',
                    'How users rate this app’s answers. Thumbs up records 5 stars, thumbs down 1 star, so the feedback reports stay comparable.'
                  )}
                </p>
              </div>
            )}
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {t(
                'admin.apps.edit.feedbackNote',
                'When disabled, the star rating is hidden under this app’s responses and the feedback API rejects submissions for it. The platform-level feedback feature must also be enabled for the rating to appear; all of it is also manageable under Admin → Feedback.'
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default FeedbackSection;
