// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { memo, useCallback, useLayoutEffect, useState, useRef, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { renderMarkdown } from '../../../config/marked.config';
import {
  LINK_HREF_ATTRIBUTE,
  LINK_MARK_ATTRIBUTE,
  LINK_WEB_ATTRIBUTE,
  isUnverifiedLinkElement
} from '../../../utils/answerLinks';
import { RENDERED_BY_IHUB_TOKEN } from '../../../utils/untrustedHtml';
import UnverifiedLinkDialog from './UnverifiedLinkDialog';
import {
  applyCitationHighlight,
  transformSourceCitations
} from '../../../utils/sourceCitationTransformer';
import {
  currentCitationHighlight,
  highlightCitation,
  openSources,
  releaseCitation,
  subscribeSources
} from '../sources/sourcesStore';
import './StreamingMarkdown.css';

/**
 * A component that renders markdown content with optimized real-time updates.
 * Content is rendered via the shared markdown renderer with centralized sanitization.
 * Citations are transformed to interactive badges post-render.
 *
 * @param {Object} props
 * @param {string} props.content - Markdown content to render
 * @param {{messageKey: string, numberOfUrl: Function, numberOfMarker: Function,
 *   byNumber: Map<number, Object>}} [props.citations] - The answer's citations
 *   (`shared/sources/citations.resolveCitations`): links to its sources and
 *   provider markers render as numbered badges. Hovering or focusing a badge
 *   highlights its passage and source card; a click or tap opens the sources
 *   panel on that card and pins the highlight.
 * @param {boolean} [props.trusted] - The content was written by an admin (an app's usage
 *   guide), not by a model or a tool: rendered with the default sanitizer profile, which keeps
 *   external images. Everything else gets the profile for untrusted content
 *   (`utils/untrustedHtml`).
 * @param {{mode: string, verified: Map<string, string>}} [props.links] - The link policy of a
 *   model's answer (`utils/answerLinks`): links to the chat's sources open the stored address,
 *   every other link asks first (`confirm`), becomes text (`text`) or stays (`allow`). Keep the
 *   object reference-stable while its addresses are unchanged: a new one re-renders the answer.
 * @param {boolean} [props.streaming] - Whether the message is actively streaming.
 *   While true the container is GPU-promoted (will-change/translateZ) for smooth
 *   incremental updates; once streaming ends the promotion is dropped so finished
 *   messages don't each hold a permanent compositor layer.
 *
 * Exported wrapped in `memo`: the component owns its DOM through
 * `dangerouslySetInnerHTML`, and React re-applies that prop whenever the object
 * it is given is not reference-identical to the previous one — it never compares
 * the HTML string. A parent re-render for an unrelated reason (hovering a chat
 * message toggles its action row, for example) would therefore wipe and rebuild
 * the whole markdown subtree, throwing away every rendered Mermaid diagram in it.
 */
function StreamingMarkdown({
  content,
  citations = null,
  links = null,
  streaming = false,
  trusted = false
}) {
  const { t } = useTranslation();
  const containerRef = useRef(null);
  const [htmlContent, setHtmlContent] = useState('');
  const lastParsedContentRef = useRef(null);
  const lastCitationsRef = useRef(null);
  const lastLinkPolicyRef = useRef(null);
  // While a link or button of the answer is pressed, new markup waits here: a
  // press and its release on two different nodes are no click on either.
  const pressedRef = useRef(false);
  const waitingHtmlRef = useRef(null);
  // The unverified link whose dialog is open: its own copy of the address, so a
  // re-render of the answer while the dialog is open changes nothing in it.
  const [pendingLink, setPendingLink] = useState(null);

  const linkPolicy = useMemo(
    () =>
      links
        ? {
            ...links,
            labels: {
              name: text =>
                t('chatMessage.unverifiedLink.name', '{{text}}, link not from a source', { text }),
              tooltip: host =>
                host
                  ? t(
                      'chatMessage.unverifiedLink.tooltip',
                      'Not from a source of this chat: {{host}}',
                      { host }
                    )
                  : t('chatMessage.unverifiedLink.tooltipNoHost', 'Not from a source of this chat')
            }
          }
        : null,
    [links, t]
  );

  // Use useLayoutEffect instead of useEffect to apply DOM changes synchronously
  // before the browser has a chance to paint
  useLayoutEffect(() => {
    // An unchanged string is no state change: re-assigning identical markup
    // would tear down and recreate every child node, which throws away
    // already-rendered Mermaid diagrams.
    const show = html => {
      if (pressedRef.current) waitingHtmlRef.current = html;
      else setHtmlContent(html);
    };

    if (!content) {
      show('');
      lastParsedContentRef.current = null;
      return;
    }

    // Re-parse when the content or the citations (their numbering) changed.
    const contentChanged = content !== lastParsedContentRef.current;
    const citationsChanged = citations !== lastCitationsRef.current;
    const linksChanged = linkPolicy !== lastLinkPolicyRef.current;

    if (contentChanged || citationsChanged || linksChanged) {
      try {
        const parsedContent = renderMarkdown(content, {
          trusted,
          transformHtml: citations?.byNumber?.size
            ? html => transformSourceCitations(html, citations)
            : undefined,
          links: linkPolicy || undefined
        });
        lastCitationsRef.current = citations;
        lastLinkPolicyRef.current = linkPolicy;
        show(parsedContent);
        lastParsedContentRef.current = content;
      } catch (error) {
        console.error('Error parsing markdown:', error);
      }
    }
  }, [content, citations, linkPolicy, trusted]);

  // The answer is rebuilt with every piece of text that arrives. Hold that back
  // from the press to just after the click, so a click on a link, a citation or
  // a button of an answer still being written is not lost.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;
    let timer = null;
    const onDown = event => {
      if (event.button > 0 || !event.target?.closest?.('a, button, [role="button"]')) return;
      clearTimeout(timer);
      pressedRef.current = true;
    };
    const onRelease = event => {
      if (!pressedRef.current) return;
      // Leaving the window ends a press; an element that loses the focus does not.
      if (event.type === 'blur' && event.target !== window) return;
      clearTimeout(timer);
      // The click comes right after the release, in the same task.
      timer = setTimeout(() => {
        pressedRef.current = false;
        const waiting = waitingHtmlRef.current;
        waitingHtmlRef.current = null;
        if (waiting !== null) setHtmlContent(waiting);
      }, 0);
    };
    const releases = ['pointerup', 'pointercancel', 'contextmenu', 'blur'];
    container.addEventListener('pointerdown', onDown);
    releases.forEach(type => window.addEventListener(type, onRelease, true));
    return () => {
      clearTimeout(timer);
      pressedRef.current = false;
      container.removeEventListener('pointerdown', onDown);
      releases.forEach(type => window.removeEventListener(type, onRelease, true));
    };
  }, []);

  // Unverified links: a click, Enter or Space opens the dialog. Only elements
  // the link pass made count (they carry the per-page token); content cannot
  // forge one.
  const lastLinkIndexRef = useRef(-1);
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !linkPolicy) return undefined;
    const linkOf = event => {
      const element = event.target?.closest?.(`[${LINK_MARK_ATTRIBUTE}]`);
      return element && container.contains(element) && isUnverifiedLinkElement(element)
        ? element
        : null;
    };
    const open = element => {
      const all = Array.from(
        container.querySelectorAll(`[${LINK_MARK_ATTRIBUTE}="${RENDERED_BY_IHUB_TOKEN}"]`)
      );
      lastLinkIndexRef.current = all.indexOf(element);
      const url = element.getAttribute(LINK_HREF_ATTRIBUTE);
      let host = '';
      try {
        host = new URL(url).host;
      } catch {
        // Not a URL the browser parses: the dialog shows the address only.
      }
      setPendingLink({ url, host, web: element.getAttribute(LINK_WEB_ATTRIBUTE) === '1' });
    };
    const onClick = event => {
      const element = linkOf(event);
      if (!element) return;
      event.preventDefault();
      event.stopPropagation();
      open(element);
    };
    const onKey = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const element = linkOf(event);
      if (!element) return;
      event.preventDefault();
      open(element);
    };
    container.addEventListener('click', onClick);
    container.addEventListener('keydown', onKey);
    return () => {
      container.removeEventListener('click', onClick);
      container.removeEventListener('keydown', onKey);
    };
  }, [linkPolicy]);

  // Focus goes back to the link after the dialog closes, found again by its
  // position: the answer may have re-rendered while the dialog was open.
  const closeLinkDialog = useCallback(() => {
    setPendingLink(null);
    requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container || container.contains(document.activeElement)) return;
      const all = container.querySelectorAll(
        `[${LINK_MARK_ATTRIBUTE}="${RENDERED_BY_IHUB_TOKEN}"]`
      );
      all[lastLinkIndexRef.current]?.focus();
    });
  }, []);

  // Citation badges: hover and focus highlight, click and tap open the
  // sources panel. Delegated on the container, whose children are replaced
  // whenever the markup changes.
  const messageKey = citations?.messageKey || null;
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !messageKey) return undefined;
    const badgeOf = event => event.target?.closest?.('[data-source-citation]');
    const numberOf = badge => Number(badge.getAttribute('data-source-citation'));
    const onEnter = event => {
      const badge = badgeOf(event);
      if (badge) highlightCitation(messageKey, numberOf(badge));
    };
    const onLeave = event => {
      const badge = badgeOf(event);
      if (!badge || badge.contains(event.relatedTarget)) return;
      releaseCitation(messageKey, numberOf(badge));
    };
    const onClick = event => {
      const badge = badgeOf(event);
      if (!badge) return;
      // A modified or middle click opens the page itself, like any link.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) {
        return;
      }
      event.preventDefault();
      const n = numberOf(badge);
      highlightCitation(messageKey, n, { pinned: true });
      openSources(messageKey, n, { opener: badge });
    };
    // A badge without a link is a button: Enter and Space press it.
    const onKey = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const badge = badgeOf(event);
      if (!badge || badge.getAttribute('role') !== 'button') return;
      onClick(event);
    };
    container.addEventListener('mouseover', onEnter);
    container.addEventListener('mouseout', onLeave);
    container.addEventListener('focusin', onEnter);
    container.addEventListener('focusout', onLeave);
    container.addEventListener('click', onClick);
    container.addEventListener('keydown', onKey);
    return () => {
      container.removeEventListener('mouseover', onEnter);
      container.removeEventListener('mouseout', onLeave);
      container.removeEventListener('focusin', onEnter);
      container.removeEventListener('focusout', onLeave);
      container.removeEventListener('click', onClick);
      container.removeEventListener('keydown', onKey);
    };
  }, [messageKey]);

  // Keep the highlighted citation's badges and passages marked, also across
  // re-renders of the markup.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !messageKey) return undefined;
    const apply = () => {
      const highlight = currentCitationHighlight();
      applyCitationHighlight(container, highlight?.messageKey === messageKey ? highlight.n : null);
    };
    apply();
    return subscribeSources(apply);
  }, [htmlContent, messageKey]);

  // Reference-stable as long as the markup is unchanged. React compares the
  // `dangerouslySetInnerHTML` prop by object identity, so a fresh literal on
  // every render would re-assign `innerHTML` — destroying and recreating every
  // child node — even when the HTML is byte-identical.
  const innerHtml = useMemo(() => ({ __html: htmlContent }), [htmlContent]);

  return (
    <>
      <div
        ref={containerRef}
        className={`markdown-content wrap-break-word whitespace-normal streaming-markdown${
          streaming ? ' is-streaming' : ''
        }`}
        // Which answer's citations these are: the sources panel returns focus to
        // a badge here, found again after the markup was rebuilt.
        data-citations-of={messageKey || undefined}
        dangerouslySetInnerHTML={innerHtml} // sanitized with DOMPurify before setState
      />
      <UnverifiedLinkDialog link={pendingLink} onClose={closeLinkDialog} />
    </>
  );
}

export default memo(StreamingMarkdown);
