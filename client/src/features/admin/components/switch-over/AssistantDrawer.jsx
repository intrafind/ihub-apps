// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Drawer from '../../../../shared/components/Drawer';
import LoadingSpinner from '../../../../shared/components/LoadingSpinner';
import { fetchSwitchOverAssistant } from '../../../../api/switchOversAdminApi';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { formatBytes } from '../../utils/systemResourcesFormat';
import { CALLOUT_CLASS } from '../formStyles';
import ReportLines from './ReportLines';
import { assistantName, langOf, switchOverError } from './switchOverUi';

function Section({ title, children }) {
  return (
    <section>
      <h3 className="mb-1 text-sm font-semibold text-fg-strong">{title}</h3>
      {children}
    </section>
  );
}

function Items({ items, lang }) {
  return (
    <ul lang={lang} className="list-disc space-y-1 pl-5 text-sm text-fg wrap-anywhere">
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  );
}

/** What the assistant becomes: the app, its files and pages, its connections. */
function AppPreview({ assistant, language }) {
  const { t, i18n } = useTranslation();
  const lang = langOf(language, i18n.language);
  const { app, project, integrations, pastAnswers } = assistant;
  const text = value => getLocalizedContent(value, language) || '';
  const starters = (app.starterPrompts || []).map(({ title, message }) => text(title || message));
  return (
    <>
      {text(app.description) && (
        <p className="text-sm text-fg" lang={lang}>
          {text(app.description)}
        </p>
      )}
      <Section title={t('admin.switchOver.preview.instructions')}>
        {text(app.system) ? (
          <div
            className="max-h-64 overflow-y-auto rounded-md border border-line bg-surface-muted p-3 text-sm whitespace-pre-wrap text-fg wrap-anywhere"
            role="region"
            aria-label={t('admin.switchOver.preview.instructions')}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
            tabIndex={0}
          >
            <span lang={lang}>{text(app.system)}</span>
          </div>
        ) : (
          <p className="text-sm text-fg-muted">{t('admin.switchOver.preview.noInstructions')}</p>
        )}
      </Section>
      {starters.length > 0 && (
        <Section title={t('admin.switchOver.preview.starters')}>
          <Items items={starters} lang={lang} />
        </Section>
      )}
      {(project?.files.length > 0 || project?.webPages.length > 0) && (
        <Section title={t('admin.switchOver.preview.knowledge', { name: project.name })}>
          <Items
            lang={lang}
            items={[
              ...project.files.map(file => `${file.name} (${formatBytes(file.bytes)})`),
              ...project.webPages.map(page => page.title || page.url)
            ]}
          />
        </Section>
      )}
      {integrations.length > 0 && (
        <Section title={t('admin.switchOver.preview.connections')}>
          <ul className="list-disc space-y-1 pl-5 text-sm text-fg wrap-anywhere" lang={lang}>
            {integrations.map(integration => (
              <li key={integration.id}>
                <span className="font-medium">
                  {text(integration.name)}
                  {integration.url && ` (${integration.url})`}
                </span>
                {integration.actions.length > 0 && (
                  <span className="block text-fg-muted">
                    {integration.actions
                      .map(action => text(action.description) || action.name)
                      .join(', ')}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {pastAnswers.length > 0 && (
        <Section title={t('admin.switchOver.preview.questions')}>
          <p className="text-sm text-fg-muted">
            {t('admin.switchOver.preview.questionCount', { count: pastAnswers.length })}
          </p>
        </Section>
      )}
    </>
  );
}

/**
 * One assistant: the app it becomes, and every line of the report about it.
 *
 * @param {Object} props
 * @param {Object} props.run - The switch-over
 * @param {Object|null} props.assistant - The assistant to show; `null` closes the drawer
 * @param {Object[]} props.lines - All lines of the report
 * @param {string} [props.reportLanguage] - Language of their texts
 * @param {() => void} props.onClose
 */
export default function AssistantDrawer({ run, assistant, lines, reportLanguage, onClose }) {
  const { t, i18n } = useTranslation();
  const [loaded, setLoaded] = useState(null);
  const key = assistant?.key;

  useEffect(() => {
    if (!key) return undefined;
    let wanted = true;
    setLoaded(null);
    fetchSwitchOverAssistant(run.id, key)
      .then(data => wanted && setLoaded({ data }))
      .catch(error => wanted && setLoaded({ error }));
    return () => {
      wanted = false;
    };
  }, [run.id, key]);

  const own = useMemo(() => lines.filter(line => line.assistantKey === key), [lines, key]);
  return (
    <Drawer
      isOpen={Boolean(assistant)}
      onClose={onClose}
      title={assistantName(assistant, t)}
      description={t('admin.switchOver.preview.description')}
      size="lg"
      bodyClassName="space-y-5 px-5 py-4"
      data-testid="switch-over-assistant"
    >
      {!loaded && <LoadingSpinner />}
      {loaded?.error && (
        <div className={CALLOUT_CLASS.danger}>
          {switchOverError(loaded.error, t, i18n.language)}
        </div>
      )}
      {loaded?.data && <AppPreview assistant={loaded.data} language={run.language} />}
      <Section title={t('admin.switchOver.preview.report')}>
        <ReportLines
          key={key}
          lines={own}
          language={reportLanguage}
          exportLanguage={run.language}
          showAssistant={false}
        />
      </Section>
    </Drawer>
  );
}
