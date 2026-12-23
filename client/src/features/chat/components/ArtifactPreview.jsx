// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { Fragment, Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import DOMPurify from 'dompurify';
import { highlightCode, renderMarkdown } from '../../../config/marked.config';
import { usePlatformConfig } from '../../../shared/contexts/platformConfigContextValue';
import useDocumentTheme from '../../../shared/hooks/useDocumentTheme';
import {
  MAX_PREVIEW_BYTES,
  artifactDisplayName,
  artifactPromptFromMessage,
  codeLanguageOf,
  formatBytes,
  previewTypeOf,
  withPreviewCsp
} from '../utils/artifactFiles';
import { libraryKitOf, withArtifactLibraries } from '../utils/artifactLibraryKit';
import { hasArtifactLibraryMarker } from '../../../../../shared/artifactLibraries.js';
import ArtifactPromptRequest from './ArtifactPromptRequest';
import OfficePdfPreview from './OfficePdfPreview';

// iHub Slides (and the icons it draws with) load only when a presentation is opened.
const SlidesPreview = lazy(() => import('../../slides/SlidesPreview'));

// A preview that fills the full-screen pane scrolls behind the composer dock; the workspace sets
// `--workspace-dock-clearance` (0 without a dock) so the last lines can still be scrolled clear.
const DOCK_CLEARANCE_1REM = 'calc(1rem + var(--workspace-dock-clearance, 0px))';
const DOCK_CLEARANCE_025REM = 'calc(0.25rem + var(--workspace-dock-clearance, 0px))';
const DOCK_CLEARANCE_2REM = 'calc(2rem + var(--workspace-dock-clearance, 0px))';

/**
 * Read what a preview shows of a blob: an object URL for a picture or PDF, the
 * text (cut at {@link MAX_PREVIEW_BYTES}) for everything readable. An SVG gets
 * both: the text for the Code view, and an object URL of the whole file for the
 * preview, which shows it as an image. A model wrote the SVG; drawn as an image
 * it runs nothing, loads nothing from other hosts and its `<style>` cannot reach
 * the page, which inline markup could.
 */
async function loadPreview(type, blob) {
  if (type === 'image' || type === 'pdf') return { url: URL.createObjectURL(blob) };
  if (type === 'slides') return { blob };
  const truncated = blob.size > MAX_PREVIEW_BYTES;
  const text = await (truncated ? blob.slice(0, MAX_PREVIEW_BYTES) : blob).text();
  if (type === 'svg') {
    return {
      text,
      truncated,
      url: URL.createObjectURL(new Blob([blob], { type: 'image/svg+xml' }))
    };
  }
  return { text, truncated };
}

/**
 * Pick the delimiter of a CSV/TSV text from its first record. Only delimiters
 * outside quoted fields count, so `"Last, First";Amount` is a semicolon file.
 */
function detectDelimiter(source) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') i += 1;
      else if (ch === '"') inQuotes = false;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === '\r' || ch === '\n') {
      break;
    } else if (ch in counts) {
      counts[ch] += 1;
    }
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

/**
 * Parse a CSV/TSV string into rows for the table preview. Auto-detects comma,
 * semicolon or tab delimiter from the header record and handles RFC 4180 quotes.
 */
function parseCsvPreview(text, maxRows = 200) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(source);

  const allRows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some(c => c !== '')) allRows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    if (row.some(c => c !== '')) allRows.push(row);
  }
  const [header = [], ...dataRows] = allRows;
  return {
    header,
    rows: dataRows.slice(0, maxRows),
    totalRows: dataRows.length
  };
}

/** Pretty-print JSON; the text as it is when it does not parse (or was cut). */
function prettyJson(text) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/**
 * Parse a Jupyter Notebook (`.ipynb`) JSON string into cells for rich preview.
 */
function parseNotebookPreview(text) {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || !Array.isArray(parsed.cells)) return null;
    const lang =
      parsed.metadata?.kernelspec?.language || parsed.metadata?.language_info?.name || 'python';
    const cells = parsed.cells.slice(0, 100).map((cell, index) => {
      const source = Array.isArray(cell?.source)
        ? cell.source.join('')
        : typeof cell?.source === 'string'
          ? cell.source
          : '';
      return {
        id: cell?.id || `cell-${index}`,
        type: cell?.cell_type === 'markdown' ? 'markdown' : 'code',
        executionCount: cell?.execution_count ?? null,
        source
      };
    });
    return { language: String(lang).toLowerCase(), cells };
  } catch {
    return null;
  }
}

/** The box a `fill` preview lives in: as big as its parent, content stacked inside. */
function FillRoot({ children, type }) {
  return (
    <div
      className="flex h-full w-full min-h-0 flex-1 flex-col"
      data-testid="artifact-preview-fill"
      data-artifact-type={type}
    >
      {children}
    </div>
  );
}

/**
 * Preview of one artifact: a picture, rendered Markdown, pretty-printed JSON
 * or highlighted code. A Word file or presentation is shown as PDF when the
 * server can convert it (`getPdf`); other Office documents and archives have no
 * preview, the panel offers their download.
 *
 * Everything rendered as HTML is sanitized: Markdown by `renderMarkdown` (with
 * the profile for untrusted content), highlighted code by DOMPurify
 * (highlight.js escapes, but the text is a model's). An SVG is shown as an
 * image, never as inline markup.
 *
 * @param {Object} props
 * @param {Object} props.artifact - Descriptor `{ id, kind, mimeType, bytes, name? }`.
 * @param {(id: string) => Promise<Blob>} props.getBlob - Fetches (and caches) the bytes.
 * @param {((id: string) => Promise<Blob>)|null} [props.getPdf] - Fetches a stored Office file as
 *   PDF; absent where the server cannot convert.
 * @param {() => void} [props.onPdfFailed] - There is no usable PDF: the caller shows something
 *   else instead of the message of the preview.
 * @param {'panel'|'fill'} [props.mode] - Who decides the size. `panel` (default) is the card in
 *   the Files drawer: a fixed share of the window, framed. `fill` takes the height and width its
 *   parent gives it (`h-full`), with no frame, rounding or padding: the immersive viewer.
 * @param {'preview'|'code'} [props.viewMode] - Controlled Preview/Code state. When given, the
 *   component draws no toggle of its own: the parent (the viewer toolbar) owns it.
 * @param {(mode: 'preview'|'code') => void} [props.onViewModeChange] - Needed with `viewMode`.
 * @param {{ send: (text: string) => void, isProcessing: boolean }|null} [props.promptHost] - The
 *   chat an HTML artifact's `sendPrompt(text)` asks: the question is shown for the user to
 *   confirm, then `send` posts it. Without it (shared links, the standalone page) `sendPrompt`
 *   does nothing.
 */
export default function ArtifactPreview({
  artifact,
  getBlob,
  getPdf = null,
  onPdfFailed,
  mode = 'panel',
  viewMode: controlledViewMode,
  onViewModeChange,
  promptHost = null
}) {
  const { t } = useTranslation();
  const { platformConfig } = usePlatformConfig();
  const theme = useDocumentTheme();
  // The CDN hosts the admin allows HTML artifacts to load scripts from; an older
  // server that does not send the list keeps the preview offline.
  const configuredHosts = platformConfig?.artifacts?.scriptHosts;
  const scriptHosts = Array.isArray(configuredHosts) ? configuredHosts : [];
  // The library kit: `<script data-ihub-lib="chart.js">` markers become the libraries' source
  // in the preview, so no CDN is needed. The Code view keeps the stored markup.
  const libraryKitEnabled = libraryKitOf(platformConfig).enabled;
  const type = previewTypeOf(artifact, { officePdf: Boolean(getPdf) });
  const name = artifactDisplayName(artifact);
  const [state, setState] = useState({ status: 'loading' });
  const [ownViewMode, setOwnViewMode] = useState('preview');
  const controlled = controlledViewMode !== undefined;
  const viewMode = controlled ? controlledViewMode : ownViewMode;
  const setViewMode = controlled ? (onViewModeChange ?? (() => {})) : setOwnViewMode;
  const fill = mode === 'fill';
  // Panel: a fixed share of the window, framed. Fill: whatever the parent gives.
  const frame = fill ? 'border-0' : 'rounded-md border border-gray-200 dark:border-gray-700';
  const tall = fill ? 'flex-1 min-h-0' : 'h-[65vh]';
  const maxTall = fill ? 'flex-1 min-h-0' : 'max-h-[60vh]';
  const Root = fill ? FillRoot : Fragment;
  const rootProps = fill ? { type } : {};
  const iframeRef = useRef(null);
  // The question the artifact asked to send, waiting for the user's decision. It belongs to the
  // artifact that asked: the viewer keys this component by artifact id, so a switch drops it.
  const [promptRequest, setPromptRequest] = useState(null);
  const promptBridge = type === 'html' && Boolean(promptHost);

  // `sendPrompt` in the frame posts a message; only this frame's are taken, and
  // while one question waits a second is ignored, so the text the user reads
  // cannot be swapped under the Send button.
  useEffect(() => {
    if (!promptBridge) return undefined;
    const onMessage = event => {
      const frame = iframeRef.current;
      // A frame sandboxed without `allow-same-origin` has an opaque origin, which a message
      // reports as the string "null"; anything else is not this artifact.
      if (!frame || event.source !== frame.contentWindow || event.origin !== 'null') return;
      const text = artifactPromptFromMessage(event.data);
      if (text) setPromptRequest(current => current ?? text);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [promptBridge]);

  useEffect(() => {
    if (!controlled) setOwnViewMode('preview');
    if (type === 'none' || type === 'office') {
      // An Office file is loaded by its own component, as PDF.
      setState({ status: type });
      return undefined;
    }
    let active = true;
    let url = null;
    setState({ status: 'loading' });
    getBlob(artifact.id)
      .then(blob => loadPreview(type, blob))
      .then(content => {
        url = content.url || null;
        if (!active) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        // The stored text is ready for the Code view at once; the frame waits
        // for the library kit (runText) when the page asks for a library.
        const waits = type === 'html' && hasArtifactLibraryMarker(content.text);
        setState({
          status: 'ready',
          ...content,
          ...(type === 'html' && !waits ? { runText: content.text } : {})
        });
        if (waits) {
          withArtifactLibraries(content.text, { enabled: libraryKitEnabled })
            // Whatever goes wrong while inlining, the page still runs, as stored.
            .catch(() => content.text)
            .then(runText => {
              if (active) setState(prev => ({ ...prev, runText }));
            });
        }
      })
      .catch(() => {
        if (active) setState({ status: 'error' });
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [artifact.id, type, getBlob, controlled, libraryKitEnabled]);

  if (state.status === 'loading') {
    return (
      <p className={`text-sm text-gray-500 dark:text-gray-400 ${fill ? 'p-4' : ''}`} role="status">
        {t('chatArtifacts.previewLoading', 'Loading preview…')}
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <p className={`text-sm text-red-700 dark:text-red-400 ${fill ? 'p-4' : ''}`} role="alert">
        {t('chatArtifacts.previewFailed', 'The preview could not be loaded.')}
      </p>
    );
  }
  if (state.status === 'none') {
    return (
      <p className={`text-sm text-gray-600 dark:text-gray-300 ${fill ? 'p-4' : ''}`}>
        {t(
          'chatArtifacts.noPreview',
          'There is no preview for this file type. Download it to open it.'
        )}
      </p>
    );
  }

  const officePdf = getPdf ? (
    <OfficePdfPreview fileId={artifact.id} getPdf={getPdf} onFailed={onPdfFailed} fill={fill} />
  ) : null;
  if (type === 'office') return <Root {...rootProps}>{officePdf}</Root>;

  const truncatedNote = state.truncated ? (
    <p
      className={`text-xs text-amber-800 dark:text-amber-200 ${fill ? 'px-4 py-1 bg-amber-50 dark:bg-amber-900/20' : 'mb-2'}`}
    >
      {t(
        'chatArtifacts.previewTruncated',
        'Showing the first {{size}}. Download the file to see all of it.',
        {
          size: formatBytes(MAX_PREVIEW_BYTES)
        }
      )}
    </p>
  ) : null;

  if (type === 'image') {
    return fill ? (
      <Root {...rootProps}>
        <div className="flex flex-1 min-h-0 items-center justify-center bg-gray-100 dark:bg-gray-900">
          <img src={state.url} alt={name} className="max-h-full max-w-full object-contain" />
        </div>
      </Root>
    ) : (
      <img
        src={state.url}
        alt={name}
        className="max-w-full h-auto rounded-md border border-gray-200 dark:border-gray-700"
      />
    );
  }

  if (type === 'slides') {
    return (
      <Root {...rootProps}>
        <Suspense
          fallback={
            <p className={`text-sm text-fg-muted ${fill ? 'p-4' : ''}`}>
              {t('chatArtifacts.previewLoading', 'Loading preview…')}
            </p>
          }
        >
          <SlidesPreview blob={state.blob} fill={fill} fallback={officePdf} />
        </Suspense>
      </Root>
    );
  }

  if (type === 'pdf') {
    return (
      <Root {...rootProps}>
        <iframe src={state.url} title={name} className={`w-full ${tall} ${frame} bg-white`} />
      </Root>
    );
  }

  // Markdown has a Code view too (the source), when the parent asks for it.
  if (type === 'markdown' && viewMode !== 'code') {
    return (
      <Root {...rootProps}>
        {truncatedNote}
        <div className={fill ? 'flex-1 min-h-0 overflow-auto' : undefined}>
          <article
            className={`prose prose-sm dark:prose-invert max-w-none ${fill ? 'mx-auto max-w-3xl px-6 py-8' : ''}`}
            style={fill ? { paddingBottom: DOCK_CLEARANCE_2REM } : undefined}
            // Sanitized by renderMarkdown (DOMPurify).
            dangerouslySetInnerHTML={{ __html: renderMarkdown(state.text) }}
          />
        </div>
      </Root>
    );
  }

  const notebook = type === 'ipynb' ? parseNotebookPreview(state.text) : null;
  const hasRichPreview =
    type === 'html' || type === 'svg' || type === 'csv' || (type === 'ipynb' && Boolean(notebook));
  const modeToggle =
    hasRichPreview && !controlled ? (
      <div className="mb-2 flex items-center justify-end">
        <div
          className="inline-flex rounded-md border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 p-0.5 text-xs"
          role="group"
          aria-label={t('chatArtifacts.viewMode', 'Preview mode')}
        >
          {[
            ['preview', t('chatArtifacts.previewTab', 'Preview')],
            ['code', t('chatArtifacts.codeTab', 'Code')]
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setViewMode(id)}
              className={`rounded px-2.5 py-1 font-medium transition-colors ${
                viewMode === id
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 shadow-xs'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    ) : null;

  if (hasRichPreview && viewMode === 'preview') {
    if (type === 'html') {
      return (
        <Root {...rootProps}>
          {truncatedNote}
          {modeToggle}
          {promptRequest && (
            <ArtifactPromptRequest
              text={promptRequest}
              busy={Boolean(promptHost?.isProcessing)}
              onSend={() => {
                const text = promptRequest;
                setPromptRequest(null);
                promptHost?.send(text);
              }}
              onCancel={() => setPromptRequest(null)}
            />
          )}
          {state.runText === undefined ? (
            <p
              className={`text-sm text-gray-500 dark:text-gray-400 ${fill ? 'p-4' : ''}`}
              role="status"
            >
              {t('chatArtifacts.previewLoading', 'Loading preview…')}
            </p>
          ) : (
            <iframe
              ref={iframeRef}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={withPreviewCsp(state.runText, {
                scriptHosts,
                theme,
                promptBridge
              })}
              title={name}
              className={`w-full ${tall} ${frame} bg-white`}
            />
          )}
        </Root>
      );
    }
    if (type === 'svg') {
      return (
        <Root {...rootProps}>
          {/* No truncation note: the image is drawn from the whole file. */}
          {modeToggle}
          <div
            className={
              fill
                ? 'flex flex-1 min-h-0 items-center justify-center overflow-auto bg-white dark:bg-gray-900 p-4 [&>img]:max-h-full [&>img]:max-w-full'
                : `flex items-center justify-center p-4 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 overflow-auto ${maxTall}`
            }
          >
            <img src={state.url} alt={name} className="max-w-full h-auto" />
          </div>
        </Root>
      );
    }
    if (type === 'csv') {
      const { header, rows, totalRows } = parseCsvPreview(state.text);
      // The row-count notice is the last line: it carries the clearance when it is shown.
      const hasMoreRows = totalRows > rows.length;
      return (
        <Root {...rootProps}>
          {truncatedNote}
          {modeToggle}
          <div
            className={`overflow-auto ${maxTall} ${fill ? '' : frame}`}
            style={fill && !hasMoreRows ? { paddingBottom: DOCK_CLEARANCE_1REM } : undefined}
          >
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700 text-xs">
              {header.length > 0 && (
                <thead className="bg-gray-50 dark:bg-gray-800 sticky top-0">
                  <tr>
                    {header.map((col, idx) => (
                      <th
                        key={idx}
                        scope="col"
                        className="px-3 py-2 text-left font-semibold text-gray-700 dark:text-gray-200 whitespace-nowrap"
                      >
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
              )}
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800 bg-white dark:bg-gray-900">
                {rows.map((row, rIdx) => (
                  <tr
                    key={rIdx}
                    className={rIdx % 2 === 1 ? 'bg-gray-50/60 dark:bg-gray-800/40' : undefined}
                  >
                    {header.map((_, cIdx) => (
                      <td
                        key={cIdx}
                        className="px-3 py-1.5 text-gray-800 dark:text-gray-200 whitespace-nowrap"
                      >
                        {row[cIdx] ?? ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasMoreRows && (
            <p
              className={`text-xs text-gray-500 dark:text-gray-400 ${fill ? 'px-4 py-1' : 'mt-1.5'}`}
              style={fill ? { paddingBottom: DOCK_CLEARANCE_025REM } : undefined}
            >
              {t('chatArtifacts.csvRowsShown', 'Showing {{shown}} of {{total}} rows.', {
                shown: rows.length,
                total: totalRows
              })}
            </p>
          )}
        </Root>
      );
    }
    if (type === 'ipynb' && notebook) {
      let codeIndex = 0;
      return (
        <Root {...rootProps}>
          {truncatedNote}
          {modeToggle}
          <div
            className={`space-y-3 overflow-auto ${maxTall} ${fill ? 'p-4' : 'pr-1'}`}
            style={fill ? { paddingBottom: DOCK_CLEARANCE_1REM } : undefined}
          >
            {notebook.cells.map(cell => {
              if (cell.type === 'markdown') {
                return (
                  <article
                    key={cell.id}
                    className="prose prose-sm dark:prose-invert max-w-none rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-3"
                    dangerouslySetInnerHTML={{ __html: renderMarkdown(cell.source) }}
                  />
                );
              }
              codeIndex += 1;
              const badge = cell.executionCount ?? codeIndex;
              const cellHtml = DOMPurify.sanitize(highlightCode(cell.source, notebook.language));
              return (
                <div
                  key={cell.id}
                  className="rounded-md border border-gray-200 dark:border-gray-700 overflow-hidden bg-gray-900"
                >
                  <div className="px-3 py-1 bg-gray-800 text-xs font-mono text-gray-400 border-b border-gray-700">
                    {`In [${badge}]:`}
                  </div>
                  <pre className="p-3 overflow-auto text-xs leading-relaxed text-gray-100">
                    <code
                      className={`hljs language-${notebook.language}`}
                      dangerouslySetInnerHTML={{ __html: cellHtml }}
                    />
                  </pre>
                </div>
              );
            })}
          </div>
        </Root>
      );
    }
  }

  const isJsonLike = type === 'json' || type === 'ipynb';
  const code = isJsonLike && !state.truncated ? prettyJson(state.text) : state.text;
  const language = isJsonLike ? 'json' : codeLanguageOf(artifact.name);
  const html = DOMPurify.sanitize(highlightCode(code, language));
  return (
    <Root {...rootProps}>
      {truncatedNote}
      {modeToggle}
      <pre
        // Focusable so the scrollable code can be read with the keyboard.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        aria-label={t('chatArtifacts.codeOf', 'Content of {{name}}', { name })}
        className={`bg-gray-900 text-gray-100 overflow-auto text-xs leading-relaxed focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          fill ? 'flex-1 min-h-0 p-4' : `rounded-md p-4 ${maxTall}`
        }`}
        style={fill ? { paddingBottom: DOCK_CLEARANCE_1REM } : undefined}
      >
        <code
          className={language ? `hljs language-${language}` : undefined}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </pre>
    </Root>
  );
}
