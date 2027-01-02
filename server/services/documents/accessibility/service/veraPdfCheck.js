// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The automatic check of a finished file: PDF/UA-1 in veraPDF, when the
 * installation has a veraPDF REST service (`platform.pdfAccessibility.veraPdfUrl`).
 *
 * It finds what a program can find. It does not know whether the reading
 * order or the description of a picture is right.
 *
 * @module services/documents/accessibility/service/veraPdfCheck
 */
import { Blob, FormData } from 'node-fetch';
import { httpFetch } from '../../../../utils/httpConfig.js';
import logger from '../../../../utils/logger.js';
import { withSpan, SpanKind, errorTypeOf } from '../../../../telemetry/spans.js';

const PROFILE = 'ua1';
const TIMEOUT_MS = 120_000;
const MOST_RULES = 50;

const listOf = value => (Array.isArray(value) ? value : value ? [value] : []);

/** The answer of veraPDF, whose shape changed between its versions. */
export function checkOf(answer) {
  const job = listOf(answer?.report?.jobs ?? answer?.jobs)[0];
  const result = listOf(job?.validationResult ?? answer?.validationResult)[0] ?? answer;
  if (typeof result?.compliant !== 'boolean') return null;
  if (result.compliant) return { state: 'passed', rules: [] };
  const rules = listOf(result.details?.ruleSummaries)
    .filter(rule => (rule.ruleStatus ?? rule.status ?? 'FAILED').toUpperCase() === 'FAILED')
    .slice(0, MOST_RULES)
    .map(({ clause, testNumber, description, failedChecks }) => ({
      clause: String(clause ?? ''),
      test: Number(testNumber) || 0,
      description: String(description ?? '').slice(0, 500),
      count: Number(failedChecks) || 1
    }));
  return { state: 'failed', rules };
}

/**
 * @param {Buffer} file
 * @param {{ url: string|null, signal?: AbortSignal, fetch?: typeof httpFetch }} options
 * @returns {Promise<{ state: 'passed'|'failed'|'notChecked'|'unavailable', rules?: Object[] }>}
 *   Never throws for a service that does not answer: the repaired file does not depend on it.
 */
export async function checkWithVeraPdf(file, { url, signal, fetch = httpFetch }) {
  if (!url) return { state: 'notChecked' };
  const form = new FormData();
  // The name of the file stays here.
  form.set('file', new Blob([file], { type: 'application/pdf' }), 'document.pdf');
  try {
    return await withSpan(
      'check_pdf veraPDF',
      { kind: SpanKind.CLIENT, attributes: { 'server.address': new URL(url).hostname } },
      async () => {
        const response = await fetch(`${url.replace(/\/+$/, '')}/api/validate/${PROFILE}`, {
          method: 'POST',
          headers: { Accept: 'application/json' },
          body: form,
          timeout: TIMEOUT_MS,
          signal,
          dependency: 'pdf_check'
        });
        if (!response.ok) {
          throw Object.assign(new Error('veraPDF refused the file'), { status: response.status });
        }
        const check = checkOf(await response.json());
        if (!check) throw new Error('veraPDF answered in a form that is not known');
        return check;
      }
    );
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    logger.warn('A repaired PDF could not be checked with veraPDF', {
      component: 'PdfAccessibility',
      status: error?.status,
      errorType: errorTypeOf(error)
    });
    return { state: 'unavailable' };
  }
}
