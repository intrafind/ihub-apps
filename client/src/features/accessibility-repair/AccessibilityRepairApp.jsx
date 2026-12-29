// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import FilePage from './components/FilePage';
import RepairPage from './components/RepairPage';
import RepairStart from './components/RepairStart';

/**
 * An app of the type `accessibility-repair`: a person uploads PDF files or an
 * archive, gets copies that look the same and that a screen reader can follow,
 * and looks at the pages the program is not sure about. Each repair and each
 * file has its own address (`?repair=<id>&file=<id>`).
 */
function AccessibilityRepairApp({ app }) {
  const [params, setParams] = useSearchParams();
  const repair = params.get('repair');
  const file = params.get('file');
  const rootRef = useRef(null);
  const place = `${repair}/${file}`;
  const shownRef = useRef(place);

  // A new screen puts the focus on its heading, so a screen reader says where the person is.
  useEffect(() => {
    if (shownRef.current === place) return;
    shownRef.current = place;
    rootRef.current.scrollTop = 0;
    rootRef.current.querySelector('h1')?.focus();
  }, [place]);

  const open = useCallback(to => setParams(to), [setParams]);
  return (
    <div
      ref={rootRef}
      className="flex h-full max-h-full min-h-0 flex-1 flex-col overflow-y-auto bg-surface"
      data-testid="accessibility-repair-app"
    >
      {!repair && <RepairStart app={app} onOpen={open} />}
      {repair && !file && <RepairPage key={repair} app={app} id={repair} onOpen={open} />}
      {repair && file && <FilePage key={place} app={app} id={repair} fileId={file} onOpen={open} />}
    </div>
  );
}

export default AccessibilityRepairApp;
