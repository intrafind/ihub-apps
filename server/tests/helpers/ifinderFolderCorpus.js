// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A result set for the golden iFinder stand-in (`golden/surfaces/ifinderStandIn.js`)
 * behind the tests of the folder view (E4 for a folder facet, slice S4b).
 *
 * `folderCorpus()` is one profile, `contracts` (the configuration of the S6a
 * contract fixtures: `navigationTree` is its folder facet), whose documents
 * sit in folders such that the stand-in's `getfacetentries` answers exactly
 * the derived fixtures in `server/tests/fixtures/ifinder/getfacetentries/`:
 *
 * | Folder                          | Documents | `application`   |
 * | ------------------------------- | --------- | --------------- |
 * | Wiki › PSO › Verträge           | 12        | 8 PDF, 4 Word   |
 * | Wiki › PSO › Prüfberichte [alt] | 7         | PDF             |
 * | Wiki › PSO › Q&A \| *neu*?      | 5         | 2 PDF, 3 Word   |
 * | Wiki › PSO › --Entwurf          | 2         | Word            |
 * | Wiki › PSO                      | 4         | PDF             |
 * | Wiki › HR                       | 10        | Word            |
 * | Fileshare › Recht               | 25        | PDF             |
 * | Exchange                        | 3         | Word            |
 *
 * So the root is Wiki 40, Fileshare 25, Exchange 3 (`root.json`), the
 * children of Wiki › PSO are 12, 7, 5 and 2 (`node.json`), and with the
 * filter `application.keyword` = PDF 8, 7 and 2 (`filtered.json`). The
 * documents of Verträge are titled "Rahmenvertrag …", so the query
 * `rahmenvertrag` finds those 12 only. One more document in Wiki › PSO ›
 * Vertraulich may be read by Eve only: no other user sees that folder.
 *
 * @module tests/helpers/ifinderFolderCorpus
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contractConfiguration, fullFieldCatalog } from './ifinderBrowserApp.js';
import { navigationTreeOf } from './ifinderSearchCorpus.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The derived `getfacetentries` fixtures. */
export const FACET_ENTRIES_DIR = path.join(here, '../fixtures/ifinder/getfacetentries');

/** A derived `getfacetentries` fixture, parsed. */
export const facetEntriesFixture = name =>
  JSON.parse(fs.readFileSync(path.join(FACET_ENTRIES_DIR, name), 'utf8'));

/** The folder facet of the `contracts` profile. */
export const FOLDER_FACET = 'navigationTree';

/** The query that finds the documents of Wiki › PSO › Verträge only. */
export const FOLDER_QUERY = 'rahmenvertrag';

/** The one reader of the folder Wiki › PSO › Vertraulich. */
export const SECRET_READER = 'eve@example.com';

/** The folders of the corpus: path, how many documents, and how many of them are PDF (the rest Word). */
const FOLDERS = [
  { path: ['Wiki', 'PSO', 'Verträge'], count: 12, pdf: 8, title: 'Rahmenvertrag' },
  { path: ['Wiki', 'PSO', 'Prüfberichte [alt]'], count: 7, pdf: 7 },
  { path: ['Wiki', 'PSO', 'Q&A | *neu*?'], count: 5, pdf: 2 },
  { path: ['Wiki', 'PSO', '--Entwurf'], count: 2, pdf: 0 },
  { path: ['Wiki', 'PSO'], count: 4, pdf: 4 },
  { path: ['Wiki', 'HR'], count: 10, pdf: 0 },
  { path: ['Fileshare', 'Recht'], count: 25, pdf: 25 },
  { path: ['Exchange'], count: 3, pdf: 0 }
];

/** One document in a folder. */
function documentIn(folder, index, { id, application, readers }) {
  return {
    id,
    title: `${folder.title ?? 'Dokument'} ${index + 1}`,
    sourceName: folder.path[0],
    sourceType: 'fileshare',
    mediaType: application === 'PDF' ? 'application/pdf' : 'application/msword',
    language: 'de',
    modificationDate: new Date(Date.UTC(2025, 0, 1) + index * 86_400_000).toISOString(),
    file: { name: `${id.replaceAll(':', '-')}.pdf`, size: 1000 },
    url: `https://files.example.com/${encodeURIComponent(id)}`,
    score: 1,
    content: '',
    fields: { application, creators: [], navigationTree: navigationTreeOf(folder.path) },
    ...(readers ? { readers } : {})
  };
}

/**
 * The folder corpus (see the module comment).
 *
 * @param {Object} [options]
 * @param {number} [options.maxcount] - The profile's `maxcount`: how many children iFinder answers at most.
 * @returns {Object} A result set for `startIFinderStandIn`.
 */
export function folderCorpus({ maxcount } = {}) {
  const documents = FOLDERS.flatMap((folder, group) =>
    Array.from({ length: folder.count }, (_, index) =>
      documentIn(folder, index, {
        id: `folder:${group}-${index}`,
        application: index < folder.pdf ? 'PDF' : 'Word'
      })
    )
  );
  documents.push(
    documentIn({ path: ['Wiki', 'PSO', 'Vertraulich'] }, 0, {
      id: 'folder:secret',
      application: 'PDF',
      readers: [SECRET_READER]
    })
  );
  return {
    note: 'Built by server/tests/helpers/ifinderFolderCorpus.js for the folder view (S4b).',
    searchProfile: null,
    profiles: [],
    documents,
    profileDocuments: {
      contracts: documents.map(document => document.id),
      offers: [],
      intranet: []
    },
    queries: {},
    configuration: contractConfiguration(),
    fieldCatalog: fullFieldCatalog(),
    facetEntries: { datepicker: ['modificationDate'], ...(maxcount ? { maxcount } : {}) }
  };
}

/**
 * A folder corpus with one level of `count` children under Wiki › Viele,
 * one document each, for the `maxcount` tests.
 *
 * @param {number} count
 * @param {Object} [options]
 * @param {number} [options.maxcount]
 * @returns {Object}
 */
export function wideFolderCorpus(count, { maxcount } = {}) {
  const corpus = folderCorpus({ maxcount });
  const wide = Array.from({ length: count }, (_, index) =>
    documentIn({ path: ['Wiki', 'Viele', `Ordner ${String(index + 1).padStart(4, '0')}`] }, 0, {
      id: `folder:wide-${index}`,
      application: 'PDF'
    })
  );
  corpus.documents.push(...wide);
  corpus.profileDocuments.contracts.push(...wide.map(document => document.id));
  return corpus;
}
