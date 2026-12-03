// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import TurndownService from 'turndown';
import { renderMarkdown } from '../config/marked.config';
import { escapeHtml } from './markdownHelpers';

const turndownService = new TurndownService();

/**
 * Convert markdown text to HTML suitable for ReactQuill
 * @param {string} markdown - The markdown text to convert
 * @param {Object} [options]
 * @param {Object} [options.links] - The link policy for a model's answer (`utils/answerLinks`),
 *   as for `renderMarkdown`. HTML that leaves the chat (the clipboard, the canvas) uses
 *   `mode: 'text'`: it cannot ask before a link opens.
 * @returns {string} HTML string
 */
export const markdownToHtml = (markdown, { links } = {}) => {
  if (!markdown || typeof markdown !== 'string') {
    return '';
  }

  try {
    return renderMarkdown(markdown, links ? { links } : {});
  } catch (error) {
    console.error('Error converting markdown to HTML:', error);
    // Never hand the raw text back as HTML: it is rendered with innerHTML by callers.
    return `<pre>${escapeHtml(markdown)}</pre>`;
  }
};

/**
 * Convert HTML text to Markdown using turndown
 * @param {string} html - The HTML text to convert
 * @returns {string} Markdown string
 */
export const htmlToMarkdown = html => {
  if (!html || typeof html !== 'string') {
    return '';
  }

  return turndownService.turndown(html);
};

export const isMarkdown = text => {
  if (!text || typeof text !== 'string') {
    return false;
  }

  // Simple heuristics to detect markdown
  const markdownPatterns = [
    /^#{1,6}\s+/, // Headers
    /\*\*.*?\*\*/, // Bold
    /\*.*?\*/, // Italic
    /`.*?`/, // Inline code
    /```[\s\S]*?```/, // Code blocks
    /^\s*[-*+]\s+/, // Unordered lists
    /^\s*\d+\.\s+/, // Ordered lists
    /^\s*>\s+/, // Blockquotes
    /\[.*?\]\(.*?\)/ // Links
  ];

  return markdownPatterns.some(pattern => pattern.test(text));
};

/**
 * Clean HTML by removing code block toolbars and interactive elements
 * This is useful for copying/downloading content without UI elements
 * @param {string} html - The HTML string to clean
 * @returns {string} Cleaned HTML string
 */
export const cleanHtmlForExport = html => {
  if (!html || typeof html !== 'string') {
    return '';
  }

  // Create a temporary DOM element to parse HTML
  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = html;

  // Remove code block toolbars (contains buttons and language labels)
  const toolbars = tempDiv.querySelectorAll('.code-block-toolbar');
  toolbars.forEach(toolbar => toolbar.remove());

  // Remove mermaid diagram controls if any
  const diagramControls = tempDiv.querySelectorAll('.mermaid-diagram-controls');
  diagramControls.forEach(control => control.remove());

  // Remove any button elements that might be left
  const buttons = tempDiv.querySelectorAll('button');
  buttons.forEach(button => button.remove());

  // Return the cleaned HTML
  return tempDiv.innerHTML;
};
