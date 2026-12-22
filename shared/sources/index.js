// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Sources — the one contract through which anything that found something for
 * the user (web search, the page reader, provider grounding, iFinder,
 * iAssistant, any tool, MCP server or integration) reports it, and through
 * which the chat shows, cites, stores, shares and acts on it.
 *
 *   agentChatLink(agentId, chatId) → path        (chatPath.js)
 *   normalizeSource(input) → Source              (source.js)
 *   mergeSources(set, frame) → SourceSet          (sourceSet.js)
 *   resolveCitations(markdown, set) → { cited, read, considered, … }   (citations.js)
 *   findTrailingSourceList(markdown, citations) → { start } | null  (trailingSourceList.js)
 *   sourcesFromGrounding(meta) → SourceFrame      (grounding.js)
 *
 * See `docs/answer-sources.md`.
 *
 * @module shared/sources
 */
export * from './url.js';
export * from './chatPath.js';
export * from './source.js';
export * from './sourceSet.js';
export * from './citations.js';
export * from './trailingSourceList.js';
export * from './grounding.js';
export * from './answerLinks.js';
