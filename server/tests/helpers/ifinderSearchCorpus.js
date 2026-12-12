// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Result sets for the golden iFinder stand-in (`golden/surfaces/ifinderStandIn.js`)
 * behind the tests of the browser's document search (E3, slice S3b).
 *
 * `contractCorpus()` is the index behind the S6a contract fixtures
 * `search-page1.json` and `search-page2.json`: their 40 hits written back the
 * way iFinder holds them (every field a list, the folder path as the prefixes
 * of `navigationTree`, the snippets as `<em>`-highlighted, HTML-escaped
 * teasers), and 103 more documents of the `contracts` profile, so that the
 * query `rahmenvertrag` finds 143 and the facet counts of page 1 come out
 * exactly as the fixture shows them, and the values of the file type facet
 * (`application.keyword`) exactly as `facet-values.json` (E4, slice S4a)
 * lists them all. The counts are taken from the fixtures, not written down
 * twice.
 *
 * The profiles `offers` and `intranet` hold a few documents of their own:
 * one in `offers` only Ada may read (per-user ACL), and one in `intranet`
 * whose teaser is hostile HTML.
 *
 * `deepCorpus(n)` is one profile of `n` documents, for deep paging.
 *
 * @module tests/helpers/ifinderSearchCorpus
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contractConfiguration, fullFieldCatalog } from './ifinderBrowserApp.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The S6a contract fixtures, relative to this file. */
export const CONTRACT_DIR = path.join(here, '../../../tests/fixtures/ifinder-browser');

/** A contract fixture, parsed. */
export const contractFixture = name =>
  JSON.parse(fs.readFileSync(path.join(CONTRACT_DIR, name), 'utf8'));

/** The query of the contract pages (S6a README: `q: "rahmenvertrag"`). */
export const CONTRACT_QUERY = 'rahmenvertrag';

/** The project item of hit 1 of page 1 (`inProject.itemId`). */
export const PROJECT_ITEM_ID = 'itm_V7mQ2xK9pLr4tZc8NwYb3A';

/** The separator of folder levels in `navigationTree`. */
const LEVEL = '\u001F';

/**
 * iFinder's `application` of each browser file type, for the documents of the
 * fixtures. `facet-values.json` lists every value of the facet and has none
 * for an archive, so the one archive hit of page 1 (`fileType: other`) counts
 * as PDF there; its `fileType` comes from its media type, not from this.
 */
const APPLICATION_OF_FILE_TYPE = {
  pdf: 'PDF',
  word: 'Word',
  excel: 'Excel',
  email: 'Outlook',
  powerpoint: 'PowerPoint',
  web: 'HTML',
  image: 'Bild',
  other: 'PDF'
};

/** A media type for each `application`, for the documents added to the fixtures'. */
const MEDIA_TYPE_OF_APPLICATION = {
  PDF: 'application/pdf',
  Word: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  Excel: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  Outlook: 'message/rfc822',
  PowerPoint: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  HTML: 'text/html'
};

/** Text as HTML-escaped as OpenSearch's `html` encoder writes it. */
export function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');
}

/** One snippet of the contract as the teaser fragment iFinder sent for it. */
export function teaserOf(segments) {
  return segments
    .map(({ text, match }) => (match ? `<em>${escapeHtml(text)}</em>` : escapeHtml(text)))
    .join('');
}

/** Every prefix of a folder path, as iFinder indexes `navigationTree`. */
export function navigationTreeOf(levels) {
  return levels.map((_, index) => levels.slice(0, index + 1).join(LEVEL));
}

/** A hit of the contract written back as a document of the result set. */
function documentOfHit(hit, score) {
  return {
    id: hit.documentId,
    title: hit.title,
    sourceName: hit.source,
    sourceType: 'sharepoint',
    mediaType: hit.mediaType,
    language: 'de',
    modificationDate: hit.modifiedAt,
    file: { name: hit.fileName, size: hit.sizeBytes },
    url: hit.deepLink,
    score,
    content: '',
    fields: {
      application: APPLICATION_OF_FILE_TYPE[hit.fileType],
      creators: hit.creators,
      navigationTree: navigationTreeOf(hit.path),
      'accessInfo.deepLink': hit.deepLink
    },
    teasers: [{ 'hit.teaser.content': hit.snippets.map(teaserOf) }]
  };
}

/** `counts` (value → how many) less what `taken` already holds, as a list of values. */
function remaining(counts, taken) {
  return Object.entries(counts).flatMap(([value, count]) =>
    new Array(count - (taken.get(value) ?? 0)).fill(value)
  );
}

/** How often each value occurs in a list of lists. */
function tally(lists) {
  const counts = new Map();
  for (const value of lists.flat()) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** A facet block of page 1 as value → count. */
function countsOf(page, facetId) {
  const block = page.facets.find(facet => facet.id === facetId);
  return Object.fromEntries(block.values.map(({ value, count }) => [value, count]));
}

/** A small document of another profile. */
function plainDocument(id, { title, sourceName, application = 'PDF', readers, teasers, date }) {
  return {
    id,
    title,
    sourceName,
    sourceType: 'fileshare',
    mediaType: MEDIA_TYPE_OF_APPLICATION[application],
    language: 'de',
    modificationDate: date,
    file: { name: `${title}.pdf`, size: 1000 },
    url: `https://intranet.example.com/${encodeURIComponent(id)}`,
    score: 1,
    content: '',
    fields: { application, creators: [], navigationTree: navigationTreeOf([sourceName]) },
    ...(teasers ? { teasers } : {}),
    ...(readers ? { readers } : {})
  };
}

/** The teaser of the `intranet` document that tries every trick. */
export const HOSTILE_TEASER =
  '<script>alert(1)</script>Die <img src=x onerror="alert(2)"><em>Kündigung</em> ' +
  '&amp; &lt;b&gt;Frist&lt;/b&gt; &#8211; <b onclick="x()"><em>nested</em> bold</b>' +
  '<!-- a comment --> <a href="javascript:alert(3)">link</a> &quot;Ende&quot;';

/**
 * The index behind the contract fixtures (see the module comment).
 *
 * @returns {Object} A result set for `startIFinderStandIn`.
 */
export function contractCorpus() {
  const page1 = contractFixture('search-page1.json');
  const page2 = contractFixture('search-page2.json');
  const hits = [...page1.items, ...page2.items];
  const fixtureDocuments = hits.map((hit, index) => documentOfHit(hit, 100 - index));

  const sources = countsOf(page1, 'sourceName.keyword');
  // Every value of the file type facet, the five of page 1 and those beyond (`hasMore`).
  const applications = Object.fromEntries(
    contractFixture('facet-values.json').items.map(({ value, count }) => [value, count])
  );
  const creators = countsOf(page1, 'creators.keyword');
  const fillerCount = page1.total - hits.length;

  const fillerSources = remaining(
    sources,
    tally(fixtureDocuments.map(document => [document.sourceName]))
  );
  const fillerApplications = remaining(
    applications,
    tally(fixtureDocuments.map(document => [document.fields.application]))
  );
  const fillerCreators = remaining(
    creators,
    tally(fixtureDocuments.map(document => document.fields.creators))
  );
  if (
    fillerSources.length !== fillerCount ||
    fillerApplications.length !== fillerCount ||
    fillerCreators.length > fillerCount
  ) {
    throw new Error('The facet counts of the contract fixtures do not add up to their total');
  }

  const fillers = Array.from({ length: fillerCount }, (_, index) => {
    const n = String(index + 1).padStart(3, '0');
    const sourceName = fillerSources[index];
    const application = fillerApplications[index];
    const creator = fillerCreators[index];
    return {
      id: `fileshare-recht:filler-${n}`,
      title: `Rahmenvertrag Anlage ${n}`,
      sourceName,
      sourceType: 'fileshare',
      mediaType: MEDIA_TYPE_OF_APPLICATION[application],
      language: 'de',
      modificationDate: new Date(Date.UTC(2023, 0, 1 + index)).toISOString(),
      file: { name: `Anlage_${n}.bin`, size: 1000 + index },
      url: `https://files.example.com/recht/Anlage_${n}`,
      score: 1,
      content: '',
      fields: {
        application,
        creators: creator ? [creator] : [],
        navigationTree: navigationTreeOf([...sourceName.split(' '), 'Archiv'])
      }
    };
  });

  const offers = [
    plainDocument('offers:open-1', {
      title: 'Angebot Wartung',
      sourceName: 'SharePoint Vertrieb',
      date: '2025-06-01T00:00:00.000Z'
    }),
    plainDocument('offers:ada-only', {
      title: 'Angebot Vertraulich',
      sourceName: 'SharePoint Vertrieb',
      readers: ['ada@example.com'],
      date: '2025-06-02T00:00:00.000Z'
    })
  ];
  const intranet = [
    plainDocument('intranet:hostile', {
      title: 'Kündigungsfristen',
      sourceName: 'Intranet',
      teasers: [{ 'hit.teaser.content': [HOSTILE_TEASER] }],
      date: '2025-07-01T00:00:00.000Z'
    })
  ];

  const contracts = [...fixtureDocuments, ...fillers];
  return {
    note: 'Built by server/tests/helpers/ifinderSearchCorpus.js from the S6a contract fixtures.',
    searchProfile: null,
    profiles: [],
    documents: [...contracts, ...offers, ...intranet],
    profileDocuments: {
      contracts: contracts.map(document => document.id),
      offers: offers.map(document => document.id),
      intranet: intranet.map(document => document.id)
    },
    queries: { [CONTRACT_QUERY]: contracts.map(document => document.id) },
    facetSize: 5,
    configuration: contractConfiguration(),
    fieldCatalog: fullFieldCatalog()
  };
}

/**
 * One profile, `contracts`, of `count` documents: `doc-0001` is the newest.
 *
 * @param {number} count
 * @returns {Object} A result set for `startIFinderStandIn`.
 */
export function deepCorpus(count) {
  const documents = Array.from({ length: count }, (_, index) => {
    const n = String(index + 1).padStart(4, '0');
    return plainDocument(`deep:doc-${n}`, {
      title: `Dokument ${n}`,
      sourceName: 'Fileshare Recht',
      date: new Date(Date.UTC(2025, 0, 1) - index * 3_600_000).toISOString()
    });
  });
  const ids = documents.map(document => document.id);
  return {
    searchProfile: null,
    profiles: [],
    documents,
    profileDocuments: { contracts: ids, offers: [], intranet: [] },
    queries: {},
    configuration: contractConfiguration(),
    fieldCatalog: fullFieldCatalog()
  };
}
