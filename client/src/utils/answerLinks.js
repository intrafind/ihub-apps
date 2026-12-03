// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Links in a rendered answer, after sanitizing.
 *
 * A read web page or document can make the model write a link the page chose.
 * `shared/sources/answerLinks.js` decides, per link, whether the chat has seen
 * its address. This pass applies the decision to the sanitized HTML, so it
 * covers every way a link gets there: Markdown links, autolinks, raw HTML
 * `<a>`, SVG links, image maps, and images from other sites that the
 * sanitizer turned into links.
 *
 * - **verified**: the link opens the source's stored address;
 * - **local**: left as it is;
 * - **unverified**, by mode:
 *   - `confirm`: the link loses its `href` and becomes a button that asks
 *     first (`<a role="button">`, so it still wraps inside a sentence).
 *     The address is kept in {@link LINK_HREF_ATTRIBUTE} next to a per-page
 *     token content cannot forge ({@link isUnverifiedLinkElement});
 *   - `text`: the link becomes its text followed by its address in `<code>`
 *     (a static file or a mail cannot ask);
 *   - `allow`: left as it is.
 *
 * Image-map areas and SVG links cannot become a button: they lose their
 * destination unless they are verified or local.
 *
 * @module utils/answerLinks
 */
import { classifyAnswerLink, readableAddress } from '../../../shared/sources/answerLinks.js';
import { RENDERED_BY_IHUB_TOKEN } from './untrustedHtml';

/** Marks an unverified link this pass made; its value is the per-page token. */
export const LINK_MARK_ATTRIBUTE = 'data-ihub-link';
/** The address of an unverified link this pass made. */
export const LINK_HREF_ATTRIBUTE = 'data-ihub-link-href';
/** `1` when that address is an http(s) address that can be opened, `0` when it can only be copied. */
export const LINK_WEB_ATTRIBUTE = 'data-ihub-link-web';

const OWN_ATTRIBUTES = [LINK_MARK_ATTRIBUTE, LINK_HREF_ATTRIBUTE, LINK_WEB_ATTRIBUTE];
const XLINK_NS = 'http://www.w3.org/1999/xlink';

const DEFAULT_LABELS = {
  name: text => `${text}, link not from a source`,
  tooltip: host =>
    host ? `Not from a source of this chat: ${host}` : 'Not from a source of this chat'
};

/**
 * Whether an element is an unverified link this pass made, not one content forged.
 *
 * @param {Element|null|undefined} element
 * @returns {boolean}
 */
export const isUnverifiedLinkElement = element =>
  Boolean(element?.getAttribute) &&
  element.getAttribute(LINK_MARK_ATTRIBUTE) === RENDERED_BY_IHUB_TOKEN &&
  element.hasAttribute(LINK_HREF_ATTRIBUTE);

const pageBase = () =>
  typeof window !== 'undefined' && window.location ? window.location.href : undefined;

const hrefOf = element =>
  element.getAttribute('href') ??
  element.getAttributeNS?.(XLINK_NS, 'href') ??
  element.getAttribute('xlink:href');

const setHref = (element, url) => {
  if (element.hasAttribute('href') || element.namespaceURI !== 'http://www.w3.org/2000/svg') {
    element.setAttribute('href', url);
  }
  if (element.hasAttributeNS?.(XLINK_NS, 'href')) element.setAttributeNS(XLINK_NS, 'href', url);
};

const dropHref = element => {
  element.removeAttribute('href');
  element.removeAttributeNS?.(XLINK_NS, 'href');
  element.removeAttribute('xlink:href');
  element.removeAttribute('target');
  element.removeAttribute('rel');
};

const isHtmlAnchor = element =>
  element.localName === 'a' && element.namespaceURI === 'http://www.w3.org/1999/xhtml';

/** The link as text followed by its address, for files and mails. */
const replaceWithText = (element, url) => {
  const doc = element.ownerDocument;
  const text = element.textContent.trim();
  const address = readableAddress(url);
  const fragment = doc.createDocumentFragment();
  const code = doc.createElement('code');
  code.textContent = address;
  if (text && text !== address && text !== url) {
    while (element.firstChild) fragment.appendChild(element.firstChild);
    fragment.appendChild(doc.createTextNode(' ('));
    fragment.appendChild(code);
    fragment.appendChild(doc.createTextNode(')'));
  } else {
    fragment.appendChild(code);
  }
  element.replaceWith(fragment);
};

/** The link as a button that asks before it opens. Drops every attribute content set. */
const makeConfirmButton = (element, decision, labels) => {
  const text = element.textContent.trim() || decision.host || decision.url;
  for (const { name } of Array.from(element.attributes)) element.removeAttribute(name);
  element.setAttribute('role', 'button');
  element.setAttribute('tabindex', '0');
  element.setAttribute('aria-haspopup', 'dialog');
  element.setAttribute('aria-label', labels.name(text));
  element.setAttribute('title', labels.tooltip(decision.host));
  element.setAttribute(LINK_MARK_ATTRIBUTE, RENDERED_BY_IHUB_TOKEN);
  element.setAttribute(LINK_HREF_ATTRIBUTE, decision.url);
  element.setAttribute(LINK_WEB_ATTRIBUTE, decision.web ? '1' : '0');
};

/**
 * Apply the link policy to sanitized HTML.
 *
 * @param {string} html - Sanitized HTML.
 * @param {object} [policy]
 * @param {'confirm'|'text'|'allow'} [policy.mode='confirm'] - What to do with an unverified link.
 * @param {Map<string, string>} [policy.verified] - From `verifiedLinkMap`: the chat's sources.
 * @param {string} [policy.base] - The page's address; defaults to `window.location.href`.
 * @param {{name?: Function, tooltip?: Function}} [policy.labels] - `name(text)` is the
 *   accessible name of an unverified link, `tooltip(host)` its tooltip.
 * @returns {string} The HTML with the policy applied.
 */
export function applyAnswerLinkPolicy(html, policy = {}) {
  const source = String(html ?? '');
  if (typeof document === 'undefined' || !source) return source;
  const settings = {
    mode: policy.mode || 'confirm',
    labels: { ...DEFAULT_LABELS, ...policy.labels },
    verified: policy.verified,
    base: policy.base ?? pageBase()
  };
  const template = document.createElement('template');
  template.innerHTML = source;
  const root = template.content;

  // Content may carry the attributes this pass uses; only this pass sets them.
  root
    .querySelectorAll(OWN_ATTRIBUTES.map(name => `[${name}]`).join(','))
    .forEach(element => OWN_ATTRIBUTES.forEach(name => element.removeAttribute(name)));

  for (const element of Array.from(root.querySelectorAll('a, area'))) {
    applyToLink(element, settings);
  }
  return template.innerHTML;
}

/** The policy for one `<a>` or `<area>`. */
function applyToLink(element, { mode, labels, verified, base }) {
  const href = hrefOf(element);
  if (href === null || href === undefined) return;
  const decision = classifyAnswerLink(href, { verified, base });
  if (decision.kind === 'none' || decision.kind === 'local') return;
  if (decision.kind === 'verified') {
    setHref(element, decision.url);
    return;
  }
  if ('sourceCitation' in (element.dataset || {})) {
    // A citation badge whose source cannot be vouched for (a page read that failed):
    // it stays a button onto the sources panel, without the address.
    dropHref(element);
    element.setAttribute('role', 'button');
    element.setAttribute('tabindex', '0');
    return;
  }
  if (mode === 'allow') return;
  if (!isHtmlAnchor(element)) dropHref(element);
  else if (mode === 'text') replaceWithText(element, decision.url);
  else makeConfirmButton(element, decision, labels);
}
