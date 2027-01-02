// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  changeRepairedFile,
  correctRepairedPage,
  downloadRepairedFile,
  fetchRepairedFile,
  fetchRepairPages
} from '../../../api/endpoints/accessibilityRepairs';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Button from '../../../shared/components/Button';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { useUnsavedChanges } from '../../admin/hooks/useUnsavedChanges';
import Choice from '../../translation/components/Choice';
import TranslationHeader from '../../translation/components/TranslationHeader';
import { usePages } from '../../translation/hooks/usePages';
import { useNotedDraft } from '../hooks/useNotedDraft';
import { usePageCorrection } from '../hooks/usePageCorrection';
import { useServerState } from '../hooks/useServerState';
import { reasonText } from '../utils/speech';
import DownloadButton from './DownloadButton';
import FileDetails from './FileDetails';
import { CheckResult, FileStatus } from './FileStatus';
import Loading from './Loading';
import PageEditor from './PageEditor';
import PagePicture from './PagePicture';
import PicturePanel from './PicturePanel';
import SpokenList, { useReadingList } from './SpokenList';

const SECTION_TITLE = 'text-base font-semibold text-fg';

/** The pages to look at, with the reason: each opens its page. */
function OpenPages({ file, page, onPage }) {
  const { t } = useTranslation();
  if (!file.openPages.length) {
    return <p className="mt-2 text-sm text-fg">{t('accessibilityRepair.file.nothing')}</p>;
  }
  return (
    <ul className="mt-2 max-h-60 divide-y divide-line overflow-y-auto rounded-control border border-line">
      {file.openPages.map(({ page: number, reasons }) => (
        <li key={number}>
          <button
            type="button"
            aria-current={number === page ? 'page' : undefined}
            onClick={() => onPage(number)}
            className={`flex w-full flex-wrap gap-x-3 py-2 pr-4 text-left text-sm text-fg hover:bg-subtle focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
              number === page ? 'border-l-4 border-primary bg-subtle-strong pl-3' : 'pl-4'
            }`}
          >
            <span className="font-medium underline">
              {t('accessibilityRepair.file.page', { page: number })}
            </span>
            <span className="sr-only">: </span>
            <span>{reasons.map(reason => reasonText(t, reason)).join(' · ')}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What the automatic check says, and what it cannot know. */
function CheckBox({ file }) {
  const { t } = useTranslation();
  return (
    <div className="text-sm">
      <CheckResult check={file.check} />
      <p className="mt-1 text-fg-muted">{t('accessibilityRepair.check.meaning')}</p>
      {file.checkRules.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-fg">
            {t('accessibilityRepair.check.rules')}
          </summary>
          {/* The words of veraPDF, which are English. */}
          <ul lang="en" className="mt-1 list-disc space-y-1 pl-5 text-fg-muted">
            {file.checkRules.map(({ clause, test, description, count }) => (
              <li key={`${clause}-${test}`}>
                {t('accessibilityRepair.check.rule', { clause, description, count })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Pager({ page, pages, onPage }) {
  const { t } = useTranslation();
  const id = useId();
  const [typed, setTyped] = useState(null);
  const go = event => {
    event.preventDefault();
    const number = Number.parseInt(typed, 10);
    if (number >= 1 && number <= pages) onPage(number);
    setTyped(null);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="ghost"
        size="icon"
        aria-disabled={page <= 1}
        aria-label={t('accessibilityRepair.file.previous')}
        onClick={() => page > 1 && onPage(page - 1)}
      >
        <Icon name="chevron-left" size="sm" />
      </Button>
      <span className="whitespace-nowrap text-sm text-fg">
        {t('accessibilityRepair.file.pageOf', { page, pages })}
      </span>
      <Button
        variant="ghost"
        size="icon"
        aria-disabled={page >= pages}
        aria-label={t('accessibilityRepair.file.next')}
        onClick={() => page < pages && onPage(page + 1)}
      >
        <Icon name="chevron-right" size="sm" />
      </Button>
      {pages > 2 && (
        <form onSubmit={go} className="flex items-center gap-2">
          <label htmlFor={id} className="text-sm text-fg">
            {t('accessibilityRepair.file.goTo')}
          </label>
          <input
            id={id}
            type="text"
            inputMode="numeric"
            value={typed ?? ''}
            onChange={event => setTyped(event.target.value)}
            className="min-h-9 w-16 rounded-control border border-line-control bg-surface px-2 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus"
          />
        </form>
      )}
    </div>
  );
}

/** Why the page is on the list, and that somebody has looked at it. */
function PageReasons({ file, page, onChange }) {
  const { t } = useTranslation();
  const [state, setState] = useState({});
  const noted = file.notedPages.find(entry => entry.page === page);
  if (!noted) return null;
  const isChecked = file.checkedPages.includes(page);
  const mark = async event => {
    setState({ busy: true });
    try {
      await onChange({
        checkedPages: event.target.checked
          ? [...file.checkedPages, page]
          : file.checkedPages.filter(number => number !== page)
      });
      setState({});
    } catch (error) {
      setState({ error: apiErrorMessage(error, t, t('accessibilityRepair.failed')) });
    }
  };
  return (
    <div
      className="rounded-control border border-line-control bg-subtle px-4 py-3"
      data-testid="repair-page-reasons"
    >
      <ul className="space-y-1 text-sm text-fg">
        {noted.reasons.map(reason => (
          <li key={reason} className="flex items-start gap-2">
            <Icon
              name={isChecked ? 'check-circle' : 'exclamation-triangle'}
              size="sm"
              className={`mt-0.5 shrink-0 ${isChecked ? 'text-success' : 'text-warning'}`}
            />
            {reasonText(t, reason)}
          </li>
        ))}
      </ul>
      <label className="mt-3 flex items-start gap-2 text-sm font-medium text-fg">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={isChecked}
          aria-disabled={state.busy}
          onChange={event => !state.busy && mark(event)}
        />
        {t('accessibilityRepair.file.looked')}
      </label>
      {state.error && <AnnouncedError message={state.error} />}
    </div>
  );
}

/**
 * @param {Object} props
 * @param {(page: number, correction: Object, version: string) => Promise<Object>} props.onCorrect
 * @param {(name: string, hasDraft: boolean) => void} props.onDraft - See `useNotedDraft`.
 * @param {(leave: () => void) => void} props.onLeave - Leaves the page, after a question if there is.
 */
function FileCheck({ id, file, onChange, onCorrect, onBuilt, onDraft, onLeave }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(() => file.openPages[0]?.page || 1);
  const [view, setView] = useState('compare');
  const [selected, setSelected] = useState(null);
  const [isCorrecting, setIsCorrecting] = useState(false);
  const announce = useAnnounce();
  const listRef = useRef(null);
  const correctRef = useRef(null);
  const wasCorrectingRef = useRef(false);
  const key = `${id}/${file.id}`;
  const revision = file.revision;
  const common = { id: key, isEnabled: true, fetchPages: fetchRepairPages };
  const original = usePages({ ...common, side: 'original', revision: 0 });
  // A fetched copy is up to date: the state of the file changed with it.
  const result = usePages({ ...common, side: 'result', revision, onUpdated: onBuilt });
  const { list, error } = useReadingList({ id, fileId: file.id, page, revision });
  const pictures = file.pictures
    .map((picture, index) => ({ ...picture, number: index + 1 }))
    .filter(picture => picture.page === page);

  const correction = usePageCorrection({ id, fileId: file.id, page, isOn: isCorrecting });
  useNotedDraft(onDraft, 'correction', correction.isChanged);
  useEffect(() => {
    // The editor is gone: back to the button that opened it.
    if (wasCorrectingRef.current && !isCorrecting) correctRef.current?.focus();
    wasCorrectingRef.current = isCorrecting;
  }, [isCorrecting]);

  const open = number =>
    onLeave(() => {
      wasCorrectingRef.current = false;
      setIsCorrecting(false);
      setPage(number);
      setSelected(null);
      announce(t('accessibilityRepair.file.pageOf', { page: number, pages: file.pages }));
    });
  // The editor takes the place of the pictures.
  const correct = () =>
    onLeave(() => {
      setSelected(null);
      setView('order');
      setIsCorrecting(true);
    });
  const saveCorrection = async (steps, version) => {
    const { openPages } = await onCorrect(page, steps, version);
    setIsCorrecting(false);
    setSelected(null);
    const isOpen = openPages.some(entry => entry.page === page);
    announce(t(`accessibilityRepair.correct.${isOpen ? 'savedOpen' : 'saved'}`));
  };
  const selectOnPage = index => {
    setSelected(index);
    listRef.current
      ?.querySelector(`[data-spoken="${index}"]`)
      ?.scrollIntoView?.({ block: 'nearest' });
  };

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6">
      {file.hasFailedBuild && (
        <div className="mb-6 flex items-start gap-2 rounded-control border border-line-control bg-subtle px-4 py-3 text-sm text-fg">
          <Icon name="exclamation-triangle" size="sm" className="mt-0.5 shrink-0 text-warning" />
          <AnnouncedError className="min-w-0" message={t('accessibilityRepair.file.notWritten')} />
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="repair-open-pages">
          <h2 id="repair-open-pages" className={SECTION_TITLE}>
            {t('accessibilityRepair.file.toCheck')}
          </h2>
          <OpenPages file={file} page={page} onPage={open} />
        </section>
        <section aria-labelledby="repair-check">
          <h2 id="repair-check" className={`${SECTION_TITLE} mb-2`}>
            {t('accessibilityRepair.table.check')}
          </h2>
          <CheckBox file={file} />
        </section>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-y border-line py-2">
        <Pager page={page} pages={file.pages} onPage={open} />
        <Choice
          label={t('accessibilityRepair.file.views')}
          value={view}
          onChange={setView}
          options={['compare', 'order'].map(value => ({
            value,
            label: t(`accessibilityRepair.file.${value}`)
          }))}
        />
      </div>

      <div
        className={`mt-4 grid gap-6 ${
          view === 'compare' ? 'xl:grid-cols-[2fr_1fr]' : 'lg:grid-cols-2'
        }`}
      >
        <div className="flex min-w-0 flex-col gap-4 sm:flex-row" data-testid={`repair-${view}`}>
          {view === 'compare' && (
            <PagePicture
              pages={original}
              page={page}
              title={t('accessibilityRepair.file.before')}
              label={t('accessibilityRepair.file.beforeAlt', { page })}
            />
          )}
          <PagePicture
            pages={result}
            page={page}
            title={t('accessibilityRepair.file.after')}
            label={t(`accessibilityRepair.file.${view === 'order' ? 'orderAlt' : 'afterAlt'}`, {
              page
            })}
            list={view === 'order' ? (isCorrecting ? correction.draft?.read : list) : null}
            selected={selected}
            onSelect={selectOnPage}
          />
        </div>
        <div className="min-w-0 space-y-6">
          <PageReasons key={page} file={file} page={page} onChange={onChange} />
          {pictures.length > 0 && !isCorrecting && (
            <section aria-labelledby="repair-pictures">
              <h2 id="repair-pictures" className={`${SECTION_TITLE} mb-2`}>
                {t('accessibilityRepair.pictures.title')}
              </h2>
              <PicturePanel
                pictures={pictures}
                language={file.language}
                document={original.document}
                onSave={picture => onChange({ pictures: [picture] })}
                onDraft={onDraft}
              />
            </section>
          )}
          {isCorrecting ? (
            <div ref={listRef}>
              <PageEditor
                correction={correction}
                language={file.language}
                selected={selected}
                onSelect={setSelected}
                onSave={saveCorrection}
                onCancel={() => onLeave(() => setIsCorrecting(false))}
              />
            </div>
          ) : (
            <section aria-labelledby="repair-speech">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h2 id="repair-speech" className={SECTION_TITLE}>
                  {t('accessibilityRepair.speech.title')}
                </h2>
                <Button ref={correctRef} size="sm" variant="secondary" onClick={correct}>
                  <Icon name="pencil" size="xs" />
                  {t('accessibilityRepair.correct.open')}
                </Button>
              </div>
              <div ref={listRef}>
                <SpokenList
                  list={list}
                  error={error}
                  language={file.language}
                  selected={selected}
                  onSelect={setSelected}
                />
              </div>
            </section>
          )}
          <section aria-labelledby="repair-details">
            <h2 id="repair-details" className={`${SECTION_TITLE} mb-2`}>
              {t('accessibilityRepair.details.title')}
            </h2>
            <FileDetails file={file} onSave={onChange} onDraft={onDraft} />
          </section>
        </div>
      </div>
    </div>
  );
}

const never = () => false;

/** One repaired file: the pages to look at, before and after, and what is read out. */
function FilePage({ app, id, fileId, onOpen }) {
  const { t, i18n } = useTranslation();
  const load = useCallback(options => fetchRepairedFile(id, fileId, options), [id, fileId]);
  const { value: file, error, setValue, reload } = useServerState(load, never);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const change = async changes => {
    const changed = await changeRepairedFile(id, fileId, changes);
    if (isMountedRef.current) setValue(changed);
  };
  const correct = async (page, correction, version) => {
    const changed = await correctRepairedPage(id, fileId, page, correction, version);
    if (isMountedRef.current) setValue(changed);
    return changed;
  };
  /** The forms with changes that are not saved. */
  const [drafts, setDrafts] = useState([]);
  const noteDraft = useCallback(
    (name, hasDraft) =>
      setDrafts(all => [...all.filter(other => other !== name), ...(hasDraft ? [name] : [])]),
    []
  );
  // The repair and the file are in the query of the address.
  const { blocker } = useUnsavedChanges(0, drafts.length, { holdsQuery: true });
  /** Where the person wants to go on this page. The title and the language stay there. */
  const [leave, setLeave] = useState(null);
  const askToLeave = go => (drafts.some(name => name !== 'details') ? setLeave({ go }) : go());

  return (
    <>
      <TranslationHeader
        app={app}
        title={file?.path.split('/').at(-1) || getLocalizedContent(app.name, i18n.language)}
        onBack={() => onOpen({ repair: id })}
      >
        {file && (
          <div className="flex flex-wrap items-center gap-3">
            <FileStatus status={file.status} />
            <DownloadButton variant="primary" onDownload={() => downloadRepairedFile(id, fileId)}>
              {t('accessibilityRepair.download')}
            </DownloadButton>
          </div>
        )}
      </TranslationHeader>
      {file ? (
        <FileCheck
          id={id}
          file={file}
          onChange={change}
          onCorrect={correct}
          onBuilt={reload}
          onDraft={noteDraft}
          onLeave={askToLeave}
        />
      ) : (
        <div className="p-8 text-center">
          {error ? (
            <AnnouncedError
              className="text-fg"
              message={apiErrorMessage(error, t, t('accessibilityRepair.failed'))}
            />
          ) : (
            <Loading />
          )}
        </div>
      )}
      <ConfirmDialog
        isOpen={Boolean(leave) || blocker.state === 'blocked'}
        title={t('accessibilityRepair.correct.leaveTitle')}
        message={t('accessibilityRepair.correct.leaveText')}
        confirmLabel={t('accessibilityRepair.correct.leave')}
        denyLabel={t('accessibilityRepair.correct.stay')}
        onConfirm={() => {
          setLeave(null);
          if (leave) leave.go();
          else blocker.proceed();
        }}
        onDeny={() => {
          setLeave(null);
          blocker.reset();
        }}
      />
    </>
  );
}

export default FilePage;
