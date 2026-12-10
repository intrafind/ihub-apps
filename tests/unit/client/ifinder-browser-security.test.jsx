// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Security and privacy controls of the iFinder browser that a source scan
 * can hold (security.md C16, C33, C34; K15):
 *
 * - No markup is built from strings anywhere in the feature folder:
 *   no `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`,
 *   `insertAdjacentHTML`, and no `<iframe` that could show document content.
 * - No live region of its own: everything said goes through `useAnnounce`.
 * - No link of its own: no `<a href`, no `window.open`. "Open in iFinder" is a
 *   button of the preview pane only, offered for an absolute `http:`/`https:`
 *   deep link and opened through `openExternalUrl` (C33, S6c).
 * - Error text is chosen by code: no `.message` and no `.detail` reaches the screen.
 * - An entry without a title (one that is denied or no longer available) never
 *   shows its document id, in text, `aria-label` or `title`.
 *
 * The behaviour these rest on (snippets as text, the restore that never names
 * a revoked document, storage without titles) is tested in the browser and
 * selection suites.
 */
import fs from 'fs';
import path from 'path';
import { render } from '@testing-library/react';

jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});
// Icon pulls in runtimeBasePath (import.meta), which jest cannot load.
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const FEATURE = path.resolve('client/src/features/ifinder-browser');

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else out.push(full);
  }
  return out;
}

/** The code of a file without its comments, so documentation may name what the code avoids. */
function codeOf(file) {
  return fs
    .readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const FILES = sourceFiles(FEATURE);
const rel = file => path.relative(FEATURE, file);

describe('source scan of the feature folder', () => {
  test('Given the folder, then it holds the browser (the scan reads something)', () => {
    expect(FILES.map(rel)).toEqual(
      expect.arrayContaining([
        'components/IFinderBrowser.jsx',
        'hooks/useSelection.js',
        'contract.js'
      ])
    );
  });

  test.each(['dangerouslySetInnerHTML', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', '<iframe'])(
    'Given any file, then it never uses %s, not even in a comment',
    pattern => {
      const hits = FILES.filter(file =>
        fs.readFileSync(file, 'utf8').toLowerCase().includes(pattern.toLowerCase())
      );
      expect(hits.map(rel)).toEqual([]);
    }
  );

  test('Given any file, then it adds no live region (aria-live, role status or alert): it speaks through useAnnounce', () => {
    const hits = FILES.filter(file =>
      /aria-live|role=["'{](status|alert)|role:\s*['"](status|alert)/.test(codeOf(file))
    );
    expect(hits.map(rel)).toEqual([]);
    expect(codeOf(path.join(FEATURE, 'components/IFinderBrowser.jsx'))).toMatch(/useAnnounce\(\)/);
  });

  test('Given any file, then it writes no link of its own: no <a href, no window.open', () => {
    const hits = FILES.filter(file => /<a\s|window\.open/.test(codeOf(file)));
    expect(hits.map(rel)).toEqual([]);
  });

  test('Given any file, then only the preview pane opens a deep link, through openExternalUrl (C33)', () => {
    const hits = FILES.filter(file =>
      /openInIFinder|openExternalUrl|deepLink/.test(codeOf(file))
    ).map(rel);
    expect(hits.filter(name => name !== 'contract.js')).toEqual([
      'components/IFinderPreviewPane.jsx'
    ]);
    const pane = codeOf(path.join(FEATURE, 'components/IFinderPreviewPane.jsx'));
    // The one call opens the checked link, never the raw field.
    expect(pane.match(/openExternalUrl\(/g)).toHaveLength(1);
    expect(pane).toMatch(/openExternalUrl\(deepLink\)/);
    expect(pane).toMatch(/const deepLink = openableLinkOf\(hit\)/);
  });

  test('Given the hooks and components, then no error message or server detail is read for display', () => {
    const screens = FILES.filter(file => /components|hooks|errorStates/.test(rel(file)));
    const hits = screens.filter(file => /\.message\b|\.detail\b/.test(codeOf(file)));
    expect(hits.map(rel)).toEqual([]);
  });

  test('Given the hooks, then a caught error is only ever passed to browserErrorOf(...), never kept raw', () => {
    const hooks = FILES.filter(entry => rel(entry).startsWith('hooks/'));
    let handlers = 0;
    for (const file of hooks) {
      const code = codeOf(file);
      // Every rejection handler and catch clause names its parameter `caught`.
      const otherName =
        /\.catch\(\s*(?!caught\b)\w+\s*=>|,\s*(?!caught\b)(error|err|e)\s*=>|catch\s*\((?!caught\))\w+\)/;
      expect([rel(file), otherName.test(code)]).toEqual([rel(file), false]);
      const uses = [...code.matchAll(/\bcaught\b/g)].length;
      const declarations = [...code.matchAll(/\bcaught\s*=>|catch \(caught\)/g)].length;
      const wrapped = [...code.matchAll(/browserErrorOf\(caught\)/g)].length;
      handlers += declarations;
      expect([rel(file), uses - declarations]).toEqual([rel(file), wrapped]);
    }
    expect(handlers).toBeGreaterThanOrEqual(5);
  });

  test('Given the selection storage, then it writes document ids and profile ids only', () => {
    const code = codeOf(path.join(FEATURE, 'selectionStorage.js'));
    expect(code).not.toMatch(/\.title\b|fileName|\.path\b|snippets/);
  });
});

describe('an entry without a title never shows its id', () => {
  const ID = 'fileshare-recht:geheim-0000-1111';

  test('Given a selected entry without title or file name, then the popover shows "Untitled document" and the id appears nowhere', () => {
    const IFinderSelectionPopover =
      require('../../../client/src/features/ifinder-browser/components/IFinderSelectionPopover').default;
    const { container } = render(
      <IFinderSelectionPopover
        entries={[
          {
            documentId: ID,
            profile: 'contracts',
            title: null,
            fileName: null,
            fileType: 'pdf',
            path: []
          }
        ]}
        profileCount={1}
        onRemove={() => {}}
        onClear={() => {}}
        onClose={() => {}}
      />
    );
    expect(container.textContent).toContain('Untitled document');
    expect(container.innerHTML).not.toContain('geheim');
    expect(
      container.querySelector('[aria-label="Remove Untitled document from the selection"]')
    ).not.toBeNull();
  });

  test('Given a hit without title or file name in the list, then no text, aria attribute or title holds its id', () => {
    const IFinderResultList =
      require('../../../client/src/features/ifinder-browser/components/IFinderResultList').default;
    const hit = {
      documentId: ID,
      title: null,
      fileName: null,
      fileType: 'other',
      sizeBytes: null,
      modifiedAt: null,
      creators: [],
      source: null,
      path: [],
      snippets: [],
      inProject: null
    };
    const { container } = render(
      <IFinderResultList
        hits={[hit]}
        total={1}
        hasMore={false}
        truncated={false}
        status="ready"
        generation={1}
        labelledBy="h"
        isSelected={() => false}
        disabledReasonOf={() => 'noRoom'}
        onToggle={() => {}}
        onExtend={() => {}}
        onSelectPage={() => {}}
        onPreview={() => {}}
        onLoadMore={() => false}
        previewedIndex={null}
      />
    );
    expect(container.textContent).toContain('Untitled document');
    expect(container.innerHTML).not.toContain('geheim');
  });
});

describe('"Open in iFinder" (C33)', () => {
  const {
    openableLinkOf
  } = require('../../../client/src/features/ifinder-browser/components/IFinderPreviewPane');

  test.each([
    ['https://ifinder.example/doc/1', 'https://ifinder.example/doc/1'],
    ['http://ifinder.example/doc/2', 'http://ifinder.example/doc/2']
  ])('Given the deep link %s, then it is offered', (deepLink, expected) => {
    expect(openableLinkOf({ deepLink })).toBe(expected);
  });

  test.each([
    'javascript:alert(1)',
    'data:text/html,<b>x</b>',
    'file:///etc/passwd',
    '/relative/path',
    '//ifinder.example/doc',
    '',
    null,
    undefined
  ])('Given the deep link %p, then no button is offered', deepLink => {
    expect(openableLinkOf({ deepLink })).toBeNull();
  });
});
