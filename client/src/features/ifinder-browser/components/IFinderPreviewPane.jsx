// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import { openExternalUrl } from '../../../utils/externalNavigation';
import { getHttpUrl } from '../../../utils/httpUrl';
import useOverlayStack, { OverlayOwner } from '../../../shared/hooks/useOverlayStack';
import FileTypeTile, { fileTypeLabelOf } from './FileTypeTile';
import { PRIMARY_BUTTON_CLASS, SECONDARY_BUTTON_CLASS } from './buttonClasses';
import { PRIMARY_TINT_CLASS, WARNING_TEXT_CLASS } from './toneClasses';
import { InProjectBadge } from './IFinderResultRow';
import { SegmentText } from './SnippetText';
import { displayTitleOf, formatBytes, formatDate, snippetTextOf } from '../format';
import { usePortalContainer } from '../../../shared/contexts/PortalContainerContext';

/** The i18n keys of the preview's metadata rows (picked, so the i18n test checks them). */
export const PREVIEW_META_KEYS = Object.freeze({
  type: 'ifinderBrowser.preview.meta.type',
  source: 'ifinderBrowser.preview.meta.source',
  author: 'ifinderBrowser.preview.meta.author',
  modified: 'ifinderBrowser.preview.meta.modified',
  size: 'ifinderBrowser.preview.meta.size',
  folder: 'ifinderBrowser.preview.meta.folder',
  profile: 'ifinderBrowser.preview.meta.profile'
});

// pdf.js and the text viewer load only when "Show document" is pressed.
const DocumentPreviewModal = lazy(
  () => import('../../documentPreview/components/DocumentPreviewModal')
);

/**
 * The document a hit names, as a source of the `ifinder` provider
 * (`shared/sources/source.js`): read through iFinder with the viewer's rights,
 * in the profile it was found in. `fileName` and `title` name a download, so
 * a saved file is never called by the document id; `url` is the hit's web
 * address, for "Open original" where the preview cannot be shown.
 *
 * @param {import('../contract').IFinderHit} hit
 * @param {string|null} profileId
 * @param {string} [title] - The title as shown ("Untitled document" for none).
 * @returns {Object}
 */
export function hitSource(hit, profileId, title) {
  const source = {
    id: `ifinder:${hit.documentId}`,
    provider: 'ifinder',
    kind: 'document',
    ref: profileId ? { id: hit.documentId, scope: profileId } : { id: hit.documentId }
  };
  if (hit.fileName) source.fileName = hit.fileName;
  if (title) source.title = title;
  const url = openableLinkOf(hit);
  if (url) source.url = url;
  return source;
}

/**
 * The address "Open in iFinder" hands to the browser: the hit's deep link
 * when it is an absolute `http:` or `https:` URL, else `null` (no button).
 * The contract normalises it already; this checks again where it is used
 * (C33), and a relative value is refused (`about:blank` resolves nothing).
 *
 * @param {import('../contract').IFinderHit} hit
 * @returns {string|null}
 */
export function openableLinkOf(hit) {
  return getHttpUrl(hit?.deepLink, 'about:blank');
}

/**
 * The preview beside the results (frontend.md 1.2, 1.9; mockup s4): the
 * document's metadata and its matches, a Select toggle, and "Show document",
 * which opens the full `DocumentPreviewModal` (pdf.js or text, lazy chunk).
 *
 * - Everything shown is text from the server's fields; no document HTML is
 *   rendered and no inline frame points at the content (C34).
 * - The passages (the hit's snippets) are toggle chips (`aria-pressed`); the
 *   chosen one is the passage the full preview jumps to.
 * - The full preview is portalled to the portal container (`document.body`, or
 *   `<ihub-app>` in a host page), so its `aria-modal`
 *   dialog does not sit inside the add dialog's; Escape still reaches the
 *   topmost layer only, through the overlay stack. A click inside it does not
 *   reach a row below.
 * - The pane takes part in the overlay stack: Escape closes it and focus goes
 *   back to the row it came from (`onClose`). Its heading takes focus when it
 *   opens; moving through the list later updates it without taking focus.
 * - Select is one toggle button with a constant label and `aria-pressed`. When
 *   the project has no room left, or the server marked the hit
 *   `selectable: false`, it is disabled and the reason stands next to it
 *   (`aria-describedby`).
 * - "Open in iFinder" (S6c, C33) is a button, not a link: only an absolute
 *   `http:`/`https:` deep link is offered, and it opens through
 *   `openExternalUrl`, which works in the Outlook pane and the extension too.
 *
 * @param {Object} props
 * @param {import('../contract').IFinderHit} props.hit
 * @param {string|null} props.profileId - The profile the hit was found in.
 * @param {string|null} props.profileName
 * @param {boolean} props.selected
 * @param {'inProject'|'notSelectable'|'noRoom'|null} props.disabledReason
 * @param {() => void} props.onToggleSelect
 * @param {boolean} [props.selectable=true] - `false` (editing a saved search): no Select button
 *   and no reason why a document cannot be selected; "In project" stays as information.
 * @param {() => void} props.onClose
 * @returns {JSX.Element}
 */
export default function IFinderPreviewPane({
  hit,
  profileId,
  profileName,
  selected,
  disabledReason,
  onToggleSelect,
  selectable = true,
  onClose
}) {
  const portalContainer = usePortalContainer();
  const { t, i18n } = useBrowserTranslation();
  const headingRef = useRef(null);
  const headingId = useId();
  const blockedReasonId = useId();
  const [passage, setPassage] = useState(-1);
  const [passageFor, setPassageFor] = useState(hit.documentId);
  const [documentOpen, setDocumentOpen] = useState(false);
  if (passageFor !== hit.documentId) {
    setPassageFor(hit.documentId);
    setPassage(-1);
  }
  const title = displayTitleOf(hit, t);
  const deepLink = openableLinkOf(hit);
  // The modal expects passages that carry text; the chosen chip's index is
  // translated into that filtered list.
  const passageTexts = hit.snippets.map(snippetTextOf);
  const passages = passageTexts.filter(Boolean);
  const initialPassageIndex =
    passage >= 0 && passageTexts[passage]
      ? passageTexts.slice(0, passage).filter(Boolean).length
      : -1;

  const { owner } = useOverlayStack(true, onClose);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const meta = [
    ['type', fileTypeLabelOf(t, hit.fileType)],
    ['source', hit.source],
    ['author', hit.creators.join(', ')],
    ['modified', formatDate(hit.modifiedAt, i18n.language)],
    ['size', formatBytes(hit.sizeBytes, i18n.language)],
    ['folder', hit.path.join(' › ')],
    ['profile', profileName]
  ].filter(([, value]) => value);

  const inProject = disabledReason === 'inProject';
  // Why Select is disabled, as the text next to it: a hit that may not be
  // selected at all, or one that no longer fits (an already selected hit can
  // always be unselected). Browse only, there is no Select and so no reason.
  let blockedReason = null;
  if (selectable && disabledReason === 'notSelectable')
    blockedReason = t('ifinderBrowser.results.notSelectable');
  else if (selectable && !selected && disabledReason === 'noRoom')
    blockedReason = t('ifinderBrowser.results.noRoom');

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-h-0 w-full flex-col border-l border-line bg-surface"
    >
      <div className="flex items-start gap-3 border-b border-line p-4">
        <FileTypeTile fileType={hit.fileType} />
        <div className="min-w-0 flex-1 space-y-2">
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="font-semibold break-words text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            {title}
          </h3>
          {inProject && <InProjectBadge />}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('ifinderBrowser.preview.close')}
          className="rounded p-1 text-fg-muted hover:bg-subtle hover:text-fg-item pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        >
          <Icon name="x-mark" size="md" aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {meta.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {meta.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-fg-tertiary">{t(PREVIEW_META_KEYS[key])}</dt>
                <dd className="break-words text-fg">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {hit.snippets.length > 0 && (
          <div>
            <h4 className="mb-2 text-xs font-semibold tracking-wide text-fg-secondary uppercase">
              {t('ifinderBrowser.preview.matches')}
            </h4>
            <ul className="space-y-2">
              {hit.snippets.map((segments, index) => (
                // eslint-disable-next-line @eslint-react/no-array-index-key
                <li key={index}>
                  <button
                    type="button"
                    aria-pressed={passage === index}
                    onClick={() => setPassage(current => (current === index ? -1 : index))}
                    className={`w-full rounded-md border px-3 py-2 text-left text-sm [overflow-wrap:anywhere] pointer-coarse:min-h-11 ${
                      passage === index
                        ? `border-primary-fg ${PRIMARY_TINT_CLASS}`
                        : 'border-subtle-strong hover:bg-surface-muted dark:hover:bg-surface-muted/50'
                    } text-fg-emphasis`}
                  >
                    <SegmentText segments={segments} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line p-3">
        <button
          type="button"
          onClick={() => setDocumentOpen(true)}
          className={`inline-flex items-center gap-1 px-3 py-1.5 ${SECONDARY_BUTTON_CLASS}`}
        >
          <Icon name="document-text" size="sm" aria-hidden="true" />
          {t('ifinderBrowser.preview.showDocument')}
        </button>
        {deepLink && (
          <button
            type="button"
            onClick={() => openExternalUrl(deepLink)}
            className={`inline-flex items-center gap-1 px-3 py-1.5 ${SECONDARY_BUTTON_CLASS}`}
          >
            <Icon name="external-link" size="sm" aria-hidden="true" />
            {t('ifinderBrowser.results.openInIFinder')}
          </button>
        )}
        {selectable && !inProject && (
          <button
            type="button"
            aria-pressed={selected}
            aria-describedby={blockedReason ? blockedReasonId : undefined}
            onClick={onToggleSelect}
            disabled={Boolean(blockedReason)}
            className={`inline-flex items-center gap-1 px-3 py-1.5 ${PRIMARY_BUTTON_CLASS}`}
          >
            {selected && <Icon name="check" size="sm" aria-hidden="true" />}
            {t('ifinderBrowser.preview.select')}
          </button>
        )}
        {blockedReason && (
          <p
            id={blockedReasonId}
            className={`self-center text-sm ${
              disabledReason === 'noRoom' ? WARNING_TEXT_CLASS : 'text-fg-secondary'
            }`}
          >
            {blockedReason}
          </p>
        )}
      </div>
      {documentOpen &&
        createPortal(
          <OverlayOwner owner={owner}>
            <Suspense fallback={null}>
              <DocumentPreviewModal
                source={hitSource(hit, profileId, title)}
                title={title}
                passages={passages}
                initialPassageIndex={initialPassageIndex}
                onClose={() => setDocumentOpen(false)}
              />
            </Suspense>
          </OverlayOwner>,
          portalContainer
        )}
    </section>
  );
}
