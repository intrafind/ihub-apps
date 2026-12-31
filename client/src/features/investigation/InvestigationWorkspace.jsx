// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline';
import Button from '../../shared/components/Button';
import Tabs from '../../shared/components/Tabs';
import FileView from './components/FileView';
import TimelineView from './components/TimelineView';
import ConflictsView from './components/ConflictsView';
import LinksView from './components/LinksView';
import ReportView from './components/ReportView';
import SourcePane from './components/SourcePane';
import { reviewReducer, withDefaults } from './logic';
import { reportHtml } from './reportHtml';

const VIEWS = {
  file: FileView,
  timeline: TimelineView,
  conflicts: ConflictsView,
  links: LinksView,
  report: ReportView
};

/**
 * A case file and what was built from it: documents, timeline, conflicting statements, links and a
 * draft report on the left, the cited page always on the right. Every human decision goes into
 * `review`; the workspace itself never rates a person or a statement.
 *
 * Fills the height of its container, which must have one. The layout follows the width of the
 * container, not of the window.
 *
 * @param {Object} props
 * @param {{ caseId: string, title: string, reference?: string, language?: string }} props.caseInfo
 * @param {Array<{ id: string, title: string, fileName?: string, pages: Array<{ page: number, text: string }> }>} props.documents
 * @param {Object} props.result - The result of the server's investigation pipeline.
 * @param {Object} [props.review] - Every human decision, one plain JSON object.
 * @param {(review: Object) => void} [props.onReviewChange]
 * @param {(output: { html: string, review: Object }) => void} [props.onExport] - Without it there is no export button.
 * @param {boolean} [props.readOnly=false]
 * @param {'file'|'timeline'|'conflicts'|'links'|'report'} [props.initialView='file']
 * @param {React.ReactNode} [props.toolbar] - Extra controls for the header.
 */
function InvestigationWorkspace({
  caseInfo,
  documents,
  result,
  review: storedReview,
  onReviewChange,
  onExport,
  readOnly = false,
  initialView = 'file',
  toolbar
}) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const [view, setView] = useState(initialView);
  // What the source pane shows: `key` names the sentence or row it belongs to.
  const [focus, setFocus] = useState(null);
  const [target, setTarget] = useState(null);
  // The person's own sentences they removed, the last one at the end: kept here so that a look at
  // another tab does not cost the way back.
  const [removed, setRemoved] = useState([]);
  const review = useMemo(() => withDefaults(storedReview), [storedReview]);
  const latestRef = useRef(review);
  latestRef.current = review;

  const docs = useMemo(() => {
    const facts = new Map((result?.documents || []).map(d => [d.id, d]));
    return documents.map(d => ({ ...facts.get(d.id), ...d }));
  }, [documents, result]);
  const docById = useMemo(() => new Map(docs.map(d => [d.id, d])), [docs]);

  const panelRef = useRef(null);
  // In a narrow container the source opens over the lower half: keep the chosen sentence in sight.
  useEffect(() => {
    const panel = panelRef.current;
    const row = focus && panel?.querySelector('[aria-current="true"]');
    if (!row) return;
    const [box, frame] = [row.getBoundingClientRect(), panel.getBoundingClientRect()];
    if (box.bottom > frame.bottom - 40)
      panel.scrollTop += Math.min(box.bottom - frame.bottom + 40, box.top - frame.top - 60);
    else if (box.top < frame.top + 48) panel.scrollTop -= frame.top + 48 - box.top;
  }, [focus]);

  const act = useCallback(
    action => {
      if (readOnly) return;
      const next = reviewReducer(latestRef.current, action, result);
      // Two decisions in one tick must build on each other.
      latestRef.current = next;
      onReviewChange?.(next);
    },
    [onReviewChange, readOnly, result]
  );
  // What opened the source pane: the focus goes back there when it closes.
  const openerRef = useRef(null);
  const showSources = useCallback((key, sources, index = 0) => {
    openerRef.current = document.activeElement;
    setFocus(sources?.length ? { key, sources, index } : null);
  }, []);
  const closeSource = () => {
    // Before the pane goes: a sentence that gets the focus shows its source if another is shown.
    if (panelRef.current?.contains(openerRef.current)) openerRef.current.focus();
    else panelRef.current?.focus();
    setFocus(null);
  };
  const conflicts = useMemo(() => result?.contradictions || [], [result]);
  const goTo = useCallback(
    (nextView, id) => {
      const sides = nextView === 'conflicts' && conflicts.find(c => c.id === id)?.sides;
      if (sides) setFocus({ key: id, sources: sides.map(side => side.source), index: 0 });
      setTarget({ id });
      setView(nextView);
    },
    [conflicts]
  );

  const tabs = [
    { id: 'file', label: t('investigation.tabs.file', 'File') },
    { id: 'timeline', label: t('investigation.tabs.timeline', 'Timeline') },
    { id: 'conflicts', label: t('investigation.tabs.conflicts', 'Conflicts') },
    { id: 'links', label: t('investigation.tabs.links', 'Links') },
    { id: 'report', label: t('investigation.tabs.report', 'Report') }
  ];
  const View = VIEWS[view];

  const exportReport = () => {
    // The report is written in the language of the case, whatever the screen is set to.
    const language = caseInfo.language || i18n.language;
    const say = i18n.getFixedT ? i18n.getFixedT(language) : t;
    onExport({
      html: reportHtml({ caseInfo, documents: docs, result, review, t: say, language }),
      review
    });
  };

  return (
    <section
      aria-labelledby={titleId}
      className="@container flex h-full min-h-0 w-full flex-col bg-bg font-sans text-fg"
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-3">
        <div className="min-w-0 flex-1 basis-52">
          <h1
            id={titleId}
            className="text-base font-semibold leading-snug @xl:text-lg text-fg-strong"
          >
            {caseInfo.title}
          </h1>
          <p className="text-sm text-fg-muted">
            {[
              caseInfo.reference,
              t('investigation.documentCount', {
                count: docs.length,
                defaultValue: '{{count}} documents'
              })
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {toolbar}
        {onExport && (
          <Button size="sm" variant="secondary" onClick={exportReport}>
            <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
            {t('investigation.export', 'Export report')}
          </Button>
        )}
      </header>
      <div className="px-4 [&>div]:mb-0">
        <Tabs
          tabs={tabs}
          activeId={view}
          onChange={id => {
            setTarget(null);
            setView(id);
          }}
          ariaLabel={t('investigation.tabs.label', 'Parts of the case')}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col @5xl:flex-row">
        <div
          key={view}
          ref={panelRef}
          id={`tabpanel-${view}`}
          role="tabpanel"
          aria-labelledby={`tab-${view}`}
          tabIndex={-1}
          className="@container/view min-h-0 min-w-0 flex-1 overflow-y-auto focus:outline-hidden"
        >
          <View
            caseInfo={caseInfo}
            docs={docs}
            docById={docById}
            result={result}
            conflicts={conflicts}
            review={review}
            act={act}
            focus={focus}
            showSources={showSources}
            goTo={goTo}
            target={target}
            readOnly={readOnly}
            removed={removed}
            setRemoved={setRemoved}
          />
        </div>
        <SourcePane
          focus={focus}
          onSelect={setFocus}
          onClose={closeSource}
          docById={docById}
          language={caseInfo.language}
          protectedPassages={result?.protectedPassages}
        />
      </div>
    </section>
  );
}

export default InvestigationWorkspace;
