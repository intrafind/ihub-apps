// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * People and texts of Outlook items as Microsoft Graph returns them, in the
 * short form iHub hands on. Mail and calendar share them.
 *
 * @module services/integrations/outlookGraphText
 */
import { htmlToText } from 'html-to-text';

/** `Name <address>`, or whichever of the two is there. */
export function personOf(recipient) {
  const { name, address } = recipient?.emailAddress || {};
  if (name && address && name !== address) return `${name} <${address}>`;
  return address || name || '';
}

/** A body as plain text: Graph converts it when asked, an HTML one is converted here. */
export function bodyTextOf(body) {
  const content = String(body?.content || '');
  if (String(body?.contentType).toLowerCase() !== 'html') return content.trim();
  return htmlToText(content, {
    wordwrap: false,
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { ignoreHref: true } }
    ]
  }).trim();
}
