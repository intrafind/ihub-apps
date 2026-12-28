// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import Button from '../../../shared/components/Button';
import MarkdownDownloadMenu from '../../../shared/components/MarkdownDownloadMenu';
import MarkdownViewer from '../../../shared/components/MarkdownViewer';
import { downloadRunFile } from '../../../api/endpoints/workflowRuns';
import { markdownToHtml, isMarkdown } from '../../../utils/markdownUtils';
import { writeClipboardHtml } from '../../../shared/utils/clipboard';
import { mainResultOf, resultText } from '../utils/runResults';
import AnnouncedError from '../../../shared/components/AnnouncedError';

/** A result longer than this many characters opens folded, with "Show the whole result". */
const FOLD_AT = 1500;

/** Classes of rendered Markdown, from the semantic tokens. */
const PROSE =
  'prose dark:prose-invert max-w-none prose-h1:text-2xl prose-h1:mb-3 prose-headings:text-fg-strong prose-p:text-fg-secondary prose-a:text-primary-fg';

/**
 * A text rendered as the page shows a result: Markdown as formatted text,
 * anything else as it is, keeping its line breaks.
 *
 * @param {{text: string}} props
 */
function ResultText({ text }) {
  if (isMarkdown(text)) {
    // markdownToHtml uses the shared renderer with its central sanitizing.
    return <div className={PROSE} dangerouslySetInnerHTML={{ __html: markdownToHtml(text) }} />;
  }
  return <p className="text-sm text-fg-secondary whitespace-pre-wrap break-words">{text}</p>;
}

/** A size in bytes, as "2 KB". */
function formatBytes(bytes) {
  if (typeof bytes !== 'number' || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * A file of the run as a tile: its name and size; a click opens it, or downloads a file only
 * its own program can show.
 *
 * @param {{name: string, bytes?: number, onOpen: Function, downloads?: boolean}} props
 */
function FileTile({ name, bytes, onOpen, downloads = false }) {
  const { t } = useTranslation();
  const size = formatBytes(bytes);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="inline-flex max-w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-left text-sm text-fg hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2"
        aria-label={
          downloads
            ? t('workflows.result.downloadFile', 'Download {{name}}', { name })
            : t('workflows.result.openFile', 'Open {{name}}', { name })
        }
        data-testid="run-result-file"
      >
        <Icon
          name={downloads ? 'download' : 'document-text'}
          className="w-4 h-4 shrink-0 text-fg-muted"
          aria-hidden="true"
        />
        <span className="truncate">{name}</span>
        {size && <span className="shrink-0 text-xs text-fg-muted">{size}</span>}
      </button>
    </li>
  );
}

/**
 * The result of a finished workflow run, first on its page: the main result
 * rendered, with Open, Copy, Download and Ask about this result, and the
 * other results of the run under it as files.
 *
 * @param {Object} props
 * @param {import('../utils/runResults').RunResultEntry[]} props.entries - From `runResultsOf()`.
 * @param {string} props.executionId - The run its files are downloaded from.
 * @param {string} props.fileBase - The start of a downloaded file's name.
 * @param {boolean} [props.partial=false] - The run stopped before its end: what it wrote so far.
 * @param {{failed: number, overLimit: number, total: number}|null} [props.leftOut] - Items of a
 *   For each the result leaves out, because they failed or were over the step's limit. Said in the card, and in what Copy and Download give.
 * @param {Function} [props.onAsk] - Starts a chat about the result; leave out to hide the action.
 * @param {boolean} [props.showTechnical=false] - Shows results that are data, as JSON, next to
 *   the others. A run whose results are only data shows them always.
 */
function RunResult({
  entries,
  executionId,
  fileBase,
  partial = false,
  leftOut = null,
  onAsk,
  showTechnical = false
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [viewer, setViewer] = useState(null);
  const [downloadFailed, setDownloadFailed] = useState(false);

  const main = mainResultOf(entries);
  const others = entries.filter(entry => entry !== main);
  const files = [];
  for (const entry of others) {
    if (entry.kind === 'file' || entry.kind === 'text') {
      files.push({ key: entry.key, name: entry.title, text: entry.text, bytes: entry.bytes });
    } else if (entry.kind === 'files') {
      entry.files.forEach((file, index) =>
        files.push({
          key: `${entry.key}-${index}`,
          name: file.name,
          text: file.text,
          bytes: file.bytes
        })
      );
    } else if (entry.kind === 'downloads') {
      files.push(
        ...entry.downloads.map(({ name, bytes, artifactId }) => ({
          key: artifactId,
          name,
          bytes,
          artifactId
        }))
      );
    }
  }
  const lists = others.filter(entry => entry.kind === 'texts');
  // Data is technical detail next to a text, a file or a list; a run whose
  // results are only data shows them, open, as its result.
  const onlyData = !main && files.length === 0 && lists.length === 0;
  const data = showTechnical || onlyData ? others.filter(entry => entry.kind === 'data') : [];
  if (!main && files.length === 0 && lists.length === 0 && data.length === 0) return null;
  const dataResult = onlyData && data.length > 0;

  const title = partial
    ? t('workflows.result.partialTitle', 'What the run wrote before it stopped')
    : main?.title || t('workflows.result.title', 'Result');
  const missingNote = [
    leftOut?.failed > 0 &&
      t(
        'workflows.result.missing',
        'This result leaves out {{failed}} of {{total}} items: they failed.',
        { failed: leftOut.failed, total: leftOut.total }
      ),
    leftOut?.overLimit > 0 &&
      t(
        'workflows.result.overLimit',
        'This result leaves out {{overLimit}} of {{total}} items: the workflow stops at its limit.',
        { overLimit: leftOut.overLimit, total: leftOut.total }
      )
  ]
    .filter(Boolean)
    .join(' ');
  const shownText = main ? resultText(main) : '';
  // Data leaves the page as a JSON block: one value as it is, several by key.
  const dataText = dataResult
    ? `\`\`\`json\n${
        data.length === 1
          ? resultText(data[0])
          : JSON.stringify(Object.fromEntries(data.map(entry => [entry.key, entry.value])), null, 2)
      }\n\`\`\``
    : '';
  // What leaves the page says what it lacks, as the page does.
  const leavingText = shownText || dataText;
  const mainText = missingNote && leavingText ? `> ${missingNote}\n\n${leavingText}` : leavingText;
  const folds = shownText.length > FOLD_AT;
  const mainName = `${fileBase}-${main?.key || 'result'}`;

  const openFile = async ({ name, text, artifactId }) => {
    if (!artifactId) {
      setViewer({ name: name.replace(/\.[^.]+$/, ''), content: text });
      return;
    }
    setDownloadFailed(false);
    try {
      await downloadRunFile(executionId, artifactId, name);
    } catch {
      setDownloadFailed(true);
    }
  };

  const copy = async () => {
    try {
      await writeClipboardHtml(markdownToHtml(mainText), mainText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The browser refused the clipboard; the button keeps its label.
    }
  };

  return (
    <section
      aria-labelledby="run-result-heading"
      className="rounded-xl border border-line bg-surface p-5"
      data-testid="run-result"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
        <h2 id="run-result-heading" className="text-lg font-semibold text-fg-strong min-w-0">
          {title}
        </h2>
        {(main || dataResult) && (
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setViewer({ name: mainName, content: mainText })}
            >
              <Icon name="arrows-pointing-out" className="w-4 h-4" aria-hidden="true" />
              {t('workflows.result.open', 'Open')}
            </Button>
            <Button variant="secondary" size="sm" onClick={copy}>
              <Icon name={copied ? 'check' : 'copy'} className="w-4 h-4" aria-hidden="true" />
              {copied ? t('workflows.output.copied', 'Copied') : t('workflows.output.copy', 'Copy')}
            </Button>
            <MarkdownDownloadMenu content={mainText} name={mainName} size="button" />
            {onAsk && (
              <Button variant="primary" size="sm" onClick={onAsk} data-testid="run-result-ask">
                <Icon name="chat-bubble-left-right" className="w-4 h-4" aria-hidden="true" />
                {t('workflows.result.ask', 'Ask about this result')}
              </Button>
            )}
          </div>
        )}
      </div>

      {missingNote && (
        <p
          className="mb-3 flex items-start gap-2 rounded-lg bg-warning-subtle px-3 py-2 text-sm text-fg"
          data-testid="run-result-missing"
        >
          <Icon
            name="exclamation-triangle"
            className="w-4 h-4 mt-0.5 shrink-0 text-warning"
            aria-hidden="true"
          />
          {missingNote}
        </p>
      )}

      {main && (
        <div>
          <div
            id="run-result-text"
            className={folds && !expanded ? 'relative max-h-96 overflow-hidden' : ''}
          >
            <ResultText text={shownText} />
            {folds && !expanded && (
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-surface"
                aria-hidden="true"
              />
            )}
          </div>
          {folds && (
            <button
              type="button"
              onClick={() => setExpanded(value => !value)}
              aria-expanded={expanded}
              aria-controls="run-result-text"
              className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary-fg hover:underline"
            >
              <Icon
                name={expanded ? 'chevron-up' : 'chevron-down'}
                className="w-4 h-4"
                aria-hidden="true"
              />
              {expanded
                ? t('workflows.result.showLess', 'Show less')
                : t('workflows.result.showAll', 'Show the whole result')}
            </button>
          )}
        </div>
      )}

      {files.length > 0 && (
        <div className={main ? 'mt-5 pt-4 border-t border-line-subtle' : ''}>
          <h3 className="text-sm font-medium text-fg-muted-strong mb-2">
            {main
              ? t('workflows.result.moreFiles', 'More files from this run')
              : t('workflows.result.files', 'Files from this run')}
          </h3>
          <ul className="flex flex-wrap gap-2">
            {files.map(file => (
              <FileTile
                key={file.key}
                name={file.name}
                bytes={file.bytes}
                downloads={Boolean(file.artifactId)}
                onOpen={() => openFile(file)}
              />
            ))}
          </ul>
          {downloadFailed && (
            <AnnouncedError
              className="mt-2 text-sm text-danger"
              message={t(
                'workflows.result.downloadFailed',
                'The file could not be downloaded. Reload the page and try again.'
              )}
            />
          )}
        </div>
      )}

      {lists.map(entry => (
        <details
          key={entry.key}
          className="mt-4 rounded-lg border border-line-subtle"
          data-testid="run-result-list"
        >
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-fg">
            {t('workflows.result.listCount', '{{title}} ({{count}})', {
              title: entry.title,
              count: entry.texts.length
            })}
          </summary>
          <ol className="divide-y divide-line-subtle border-t border-line-subtle">
            {entry.texts.map((text, index) => (
              <li key={index} className="px-3 py-3">
                <ResultText text={text} />
              </li>
            ))}
          </ol>
        </details>
      ))}

      {data.map(entry => (
        <details
          key={entry.key}
          open={dataResult}
          className="mt-4 rounded-lg border border-line-subtle"
          data-testid="run-result-data"
        >
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-fg">
            {entry.title}
          </summary>
          <pre className="border-t border-line-subtle bg-surface-inset p-3 text-xs text-fg overflow-auto">
            {JSON.stringify(entry.value, null, 2)}
          </pre>
        </details>
      ))}

      {viewer && (
        <MarkdownViewer
          content={viewer.content}
          name={viewer.name}
          onClose={() => setViewer(null)}
        />
      )}
    </section>
  );
}

export default RunResult;
