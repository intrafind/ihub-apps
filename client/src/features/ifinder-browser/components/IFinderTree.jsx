// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useBrowserTranslation } from '../wording';
import Icon from '../../../shared/components/Icon';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { ERROR_TEXT_CLASS, PRIMARY_TINT_CLASS } from './toneClasses';
import { childNodeOf } from '../contract';
import { pathKeyOf } from '../hooks/useIFinderFolderTree';

/** Indentation of one folder level, in pixels. */
const LEVEL_INDENT_PX = 16;

/**
 * Whether a folder can be opened. iFinder does not say whether a folder has
 * subfolders, so the server sends `hasChildren` only as `false`, for a folder
 * at `MAX_TREE_DEPTH`: any other folder may have some and offers →, until its
 * subfolders came back empty for the current search (it is a leaf then).
 *
 * @param {import('../contract').IFinderFacetValue} item
 * @param {import('../hooks/useIFinderFolderTree').FolderLevel} level - The folder's own
 *   level (its subfolders).
 * @returns {boolean}
 */
export function isExpandable(item, level) {
  if (item.hasChildren === false) return false;
  return !(level.status === 'ready' && level.items.length === 0);
}

/**
 * The folders on screen, in reading order: each top-level folder, followed by
 * the folders inside it while it is open. The keyboard moves through this list.
 *
 * @param {ReturnType<typeof import('../hooks/useIFinderFolderTree').useIFinderFolderTree>} tree
 * @returns {Array<{key: string, path: string[], label: string, parentKey: string|null,
 *   expandable: boolean, expanded: boolean}>}
 */
export function visibleFoldersOf(tree) {
  const out = [];
  const walk = (parentPath, parentKey) => {
    for (const item of tree.levelOf(parentPath).items) {
      const path = childNodeOf(parentPath, item.value);
      const key = pathKeyOf(path);
      const expandable = isExpandable(item, tree.levelOf(path));
      const expanded = expandable && tree.isExpanded(path);
      out.push({ key, path, label: item.label, parentKey, expandable, expanded });
      if (expanded) walk(path, key);
    }
  };
  walk([], null);
  return out;
}

/** Whether two folder paths are the same folder. */
function samePath(a, b) {
  return Array.isArray(a) && Array.isArray(b) && pathKeyOf(a) === pathKeyOf(b);
}

/**
 * The key of the folder on screen nearest to `path`: the folder itself, else
 * the closest folder it is in. `null` when none of them is on screen.
 *
 * @param {string[]} path
 * @param {Map<string, unknown>} shown - The folders on screen by key.
 * @returns {string|null}
 */
function nearestShownKeyOf(path, shown) {
  for (let length = path.length; length > 0; length -= 1) {
    const key = pathKeyOf(path.slice(0, length));
    if (shown.has(key)) return key;
  }
  return null;
}

/** Whether focus has gone to nowhere (the page body), as when the focused element left the page. */
function focusIsLost() {
  const active = document.activeElement;
  return !active || active === document.body;
}

/**
 * Whether a key press is a character for type-ahead: one printable character
 * without Ctrl, Cmd or Alt (those belong to the browser and the dialog).
 *
 * @param {KeyboardEvent} event
 * @returns {boolean}
 */
function isTypeAheadKey(event) {
  return (
    event.key.length === 1 &&
    event.key.trim() !== '' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  );
}

/**
 * Type-ahead: the next folder on screen after `index` whose name starts with
 * `character`, wrapping around.
 *
 * @param {Array<{key: string, label: string}>} folders - The folders on screen.
 * @param {number} index - The focused folder's.
 * @param {string} character
 * @returns {string|null} Its key; `null` when no folder starts with it.
 */
function typeAheadKeyOf(folders, index, character) {
  const wanted = character.toLocaleLowerCase();
  for (let step = 1; step <= folders.length; step += 1) {
    const candidate = folders[(index + step) % folders.length];
    if (candidate.label.toLocaleLowerCase().startsWith(wanted)) return candidate.key;
  }
  return null;
}

/**
 * One level of the tree: the folders inside `parentPath`, each with its own
 * level when it is open. `dimmed`: a level around it is dimmed already (an
 * earlier search's folders), so its own groups are not dimmed twice.
 */
function FolderLevel({ parentPath, depth, dimmed, context }) {
  const { tree } = context;
  const { items } = tree.levelOf(parentPath);
  return items.map((item, index) => (
    <FolderNode
      key={item.value}
      item={item}
      path={childNodeOf(parentPath, item.value)}
      depth={depth}
      position={index + 1}
      setSize={items.length}
      dimmed={dimmed}
      context={context}
    />
  ));
}

/**
 * One folder: a `treeitem` row named "Hosting, 37 documents" (its chevron, a
 * mouse shortcut for → and ←, its icon, name and count; a click on the row
 * chooses the folder), the note while its subfolders load or after they
 * failed (said through the page's live region too), and its subfolders as a
 * `group` while it is open: `aria-busy` and dimmed while they are an earlier
 * search's, shown until the current search's arrive.
 *
 * The `treeitem` is the row only, with the `group` beside it in a
 * presentational `li` and tied to it by `aria-owns` (the structure of the APG
 * navigation tree view example): a `treeitem` that held its subfolders would
 * hold their names and counts in its own text too, which its accessible name
 * does not say (axe `label-content-name-mismatch`).
 */
function FolderNode({ item, path, depth, position, setSize, dimmed, context }) {
  const { t, i18n } = useBrowserTranslation();
  const announce = useAnnounce();
  const {
    tree,
    tabStopKey,
    selectedNode,
    excluded,
    register,
    lostFocusKeyRef,
    onChoose,
    onToggle
  } = context;
  const groupId = useId();
  const noteId = useId();
  const rowRef = useRef(null);
  const key = pathKeyOf(path);
  const level = tree.levelOf(path);
  const expandable = isExpandable(item, level);
  const expanded = expandable && tree.isExpanded(path);
  const selected = samePath(path, selectedNode);
  // The chosen folder of an excluding group: struck through, and "not Hosting" to a screen reader.
  const struck = selected && excluded;
  const loading = expanded && level.status === 'loading' && level.items.length === 0;
  const failed = expandable && !expanded && level.status === 'error';
  const grouped = expanded && level.items.length > 0;
  const noteIndent = { paddingLeft: `${depth * LEVEL_INDENT_PX + 32}px` };

  // A row that goes while it has focus (a new search's folders replaced it, its
  // parent closed) tells the tree, which gives focus to the nearest folder left.
  // A layout cleanup runs while the row is still on the page.
  useLayoutEffect(() => {
    const row = rowRef.current;
    return () => {
      if (row && row === document.activeElement) lostFocusKeyRef.current = key;
    };
  }, [key, lostFocusKeyRef]);

  // Its subfolders failed: said once, not only in the note the row points to.
  const failedBeforeRef = useRef(failed);
  useEffect(() => {
    if (failed && !failedBeforeRef.current) announce(t('ifinderBrowser.tree.failed'));
    failedBeforeRef.current = failed;
  }, [failed, announce, t]);

  return (
    <li role="none">
      {/* The treeitem is the interactive element; its keys are handled by the tree. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
      <div
        ref={element => {
          rowRef.current = element;
          register(key, element);
        }}
        role="treeitem"
        data-tree-key={key}
        tabIndex={key === tabStopKey ? 0 : -1}
        aria-label={t('ifinderBrowser.facets.value', {
          label: struck
            ? t('ifinderBrowser.facets.excludedValue', { label: item.label })
            : item.label,
          count: item.count
        })}
        aria-level={depth}
        aria-setsize={setSize}
        aria-posinset={position}
        aria-expanded={expandable ? expanded : undefined}
        aria-selected={selected ? true : undefined}
        aria-busy={loading || undefined}
        aria-owns={grouped ? groupId : undefined}
        aria-describedby={failed ? noteId : undefined}
        onClick={event => {
          if (event.target.closest('[data-tree-toggle]')) onToggle(path, !expanded);
          else onChoose(path);
        }}
        style={{ paddingLeft: `${(depth - 1) * LEVEL_INDENT_PX + 4}px` }}
        className={[
          'flex cursor-pointer items-center gap-1.5 rounded py-1 pr-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset pointer-coarse:min-h-11',
          selected
            ? `${PRIMARY_TINT_CLASS} font-medium text-fg`
            : 'text-fg hover:bg-surface-muted dark:hover:bg-surface-muted/50'
        ].join(' ')}
      >
        {expandable ? (
          // At least 24 × 24 px: WCAG 2.2 2.5.8 (target size).
          <span
            data-tree-toggle
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-tertiary hover:text-fg"
          >
            <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size="xs" aria-hidden="true" />
          </span>
        ) : (
          <span className="h-6 w-6 shrink-0" aria-hidden="true" />
        )}
        <Icon
          name={expanded ? 'folder-open' : 'folder'}
          size="sm"
          aria-hidden="true"
          className="shrink-0 text-fg-tertiary"
        />
        <span
          data-excluded={struck || undefined}
          className={`min-w-0 flex-1 truncate ${struck ? 'line-through' : ''}`}
          title={item.label}
        >
          {item.label}
        </span>{' '}
        <span aria-hidden="true" className="text-xs text-fg-tertiary tabular-nums">
          {new Intl.NumberFormat(i18n.language).format(item.count)}
        </span>
      </div>
      {loading && (
        <div style={noteIndent} className="py-1 text-xs text-fg-tertiary">
          {t('ifinderBrowser.tree.loading')}
        </div>
      )}
      {failed && (
        <div id={noteId} style={noteIndent} className={`py-1 text-xs ${ERROR_TEXT_CLASS}`}>
          {t('ifinderBrowser.tree.failed')}
        </div>
      )}
      {grouped && (
        <ul
          id={groupId}
          role="group"
          aria-busy={level.stale || undefined}
          className={level.stale && !dimmed ? 'opacity-70' : undefined}
        >
          <FolderLevel
            parentPath={path}
            depth={depth + 1}
            dimmed={dimmed || level.stale}
            context={context}
          />
        </ul>
      )}
    </li>
  );
}

/**
 * The folder facet as an ARIA tree (plan S8; frontend.md 1.8; WAI-ARIA APG
 * "Tree View", single-select): one Tab stop (roving `tabIndex`), the folders
 * of the top level first, each folder's subfolders loaded the first time it is
 * opened (`useIFinderFolderTree`).
 *
 * | Key | Effect |
 * | --- | --- |
 * | ↓ / ↑ | next / previous folder on screen |
 * | → | a closed folder opens; its subfolders load once (with counts) and focus moves to the first one; none came back: the folder is a leaf and focus stays. An open folder: focus to its first subfolder |
 * | ← | an open folder closes; else focus to the folder it is in |
 * | Home / End | first / last folder on screen |
 * | Enter / Space | the folder becomes the filter (the results reload, with or without a query) |
 * | a character | the next folder on screen whose name starts with it |
 *
 * A click on a folder chooses it; a click on its chevron opens or closes it.
 * The chosen folder is `aria-selected`; while it is inside a closed folder,
 * the nearest folder on screen that holds it is the Tab stop. Folder names are
 * the server's and render as text.
 *
 * While the top level shows an earlier search's folders (the current one's
 * load), the tree is `aria-busy` and dimmed. When the focused folder leaves
 * the page (a new search's folders came without it, its parent closed),
 * focus goes to the nearest folder on screen that held it, else to the Tab
 * stop, else to `onFocusLost`.
 *
 * @param {Object} props
 * @param {string} props.label - The facet's label, the tree's accessible name.
 * @param {string} [props.describedBy] - Id of the caption "Counts include subfolders".
 * @param {ReturnType<typeof import('../hooks/useIFinderFolderTree').useIFinderFolderTree>} props.tree
 * @param {string[]|null} props.selectedNode - The chosen folder's path.
 * @param {boolean} [props.excluded=false] - The Folder group leaves the chosen folder out
 *   (plan S13): its name is struck through and reads "not Hosting, 37 documents".
 * @param {(node: string[]) => void} props.onSelect - A folder was chosen (not called for the
 *   chosen one again).
 * @param {() => void} [props.onFocusLost] - The focused folder left the page and no folder is
 *   left to take focus.
 * @returns {JSX.Element|null} `null` while the top level has no folder.
 */
export default function IFinderTree({
  label,
  describedBy,
  tree,
  selectedNode,
  excluded = false,
  onSelect,
  onFocusLost
}) {
  const elementsRef = useRef(new Map());
  const [activeKey, setActiveKey] = useState(null);
  /** The folder opened with →: focus goes to its first subfolder once it is there. */
  const pendingChildFocusRef = useRef(null);
  /** The key of the focused folder that just left the page (set by its row as it goes). */
  const lostFocusKeyRef = useRef(null);

  const folders = visibleFoldersOf(tree);
  const byKey = new Map(folders.map((folder, index) => [folder.key, { folder, index }]));
  const rootStale = tree.levelOf([]).stale;
  // The chosen folder, or the nearest folder on screen it is in.
  const selectedShownKey = selectedNode ? nearestShownKeyOf(selectedNode, byKey) : null;
  let tabStopKey = folders[0]?.key ?? null;
  if (activeKey && byKey.has(activeKey)) tabStopKey = activeKey;
  else if (selectedShownKey) tabStopKey = selectedShownKey;

  const register = useCallback((key, element) => {
    if (element) elementsRef.current.set(key, element);
    else elementsRef.current.delete(key);
  }, []);

  const focusKey = key => {
    setActiveKey(key);
    elementsRef.current.get(key)?.focus();
  };

  const onChoose = path => {
    focusKey(pathKeyOf(path));
    if (!samePath(path, selectedNode)) onSelect(path);
  };

  const onToggle = (path, open) => {
    if (open) tree.expand(path);
    else tree.collapse(path);
  };

  // The focused folder left the page: focus goes to the nearest folder left
  // (its own new row, a folder it was in, the Tab stop), unless the user has
  // put it somewhere already. Before paint, so focus does not flicker.
  useLayoutEffect(() => {
    const lostKey = lostFocusKeyRef.current;
    if (!lostKey) return;
    lostFocusKeyRef.current = null;
    if (!focusIsLost()) return;
    const target = nearestShownKeyOf(JSON.parse(lostKey), byKey) ?? tabStopKey;
    if (target) focusKey(target);
    else onFocusLost?.();
  });

  // → on a folder whose subfolders were not there yet: once they are, focus
  // goes to the first, as long as the user has not moved on.
  useEffect(() => {
    const parentKey = pendingChildFocusRef.current;
    if (!parentKey) return;
    const entry = byKey.get(parentKey);
    if (!entry) {
      pendingChildFocusRef.current = null;
      return;
    }
    const level = tree.levelOf(entry.folder.path);
    // Waits while the subfolders are asked for (or about to be); a failed or empty answer ends it.
    const settled = level.status === 'ready' || level.status === 'error';
    if (!entry.folder.expanded || level.items.length === 0) {
      if (settled) pendingChildFocusRef.current = null;
      return;
    }
    pendingChildFocusRef.current = null;
    if (document.activeElement !== elementsRef.current.get(parentKey)) return;
    const first = folders[entry.index + 1];
    if (first && first.parentKey === parentKey) focusKey(first.key);
  });

  if (folders.length === 0) return null;

  /** → : open a closed folder (its first subfolder gets focus once loaded), or enter an open one. */
  const openOrEnter = ({ folder, index }) => {
    if (!folder.expandable) return;
    const next = folders[index + 1];
    if (folder.expanded && next?.parentKey === folder.key) {
      focusKey(next.key);
      return;
    }
    pendingChildFocusRef.current = folder.key;
    tree.expand(folder.path);
  };

  /** ← : close an open folder, else go to the folder it is in. */
  const closeOrLeave = ({ folder }) => {
    if (folder.expanded) tree.collapse(folder.path);
    else if (folder.parentKey) focusKey(folder.parentKey);
  };

  const choose = ({ folder }) => onChoose(folder.path);

  /** The tree's keys (see the table above); each is handled even when it moves nothing. */
  const keyActions = new Map([
    ['ArrowDown', ({ index }) => index < folders.length - 1 && focusKey(folders[index + 1].key)],
    ['ArrowUp', ({ index }) => index > 0 && focusKey(folders[index - 1].key)],
    ['Home', () => focusKey(folders[0].key)],
    ['End', () => focusKey(folders.at(-1).key)],
    ['ArrowRight', openOrEnter],
    ['ArrowLeft', closeOrLeave],
    ['Enter', choose],
    [' ', choose]
  ]);

  /**
   * Type-ahead on a character key.
   *
   * @returns {boolean} Whether a folder starting with it got focus (the key is then handled).
   */
  const typeAhead = (event, { index }) => {
    if (!isTypeAheadKey(event)) return false;
    const key = typeAheadKeyOf(folders, index, event.key);
    if (key) focusKey(key);
    return key !== null;
  };

  const onKeyDown = event => {
    const entry = byKey.get(event.target?.dataset?.treeKey);
    if (!entry) return;
    // Any other key than → ends a wait for subfolders: the user has moved on.
    pendingChildFocusRef.current = null;
    const action = keyActions.get(event.key);
    if (action) action(entry);
    const handled = action !== undefined || typeAhead(event, entry);
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const context = {
    tree,
    tabStopKey,
    selectedNode,
    excluded,
    register,
    lostFocusKeyRef,
    onChoose,
    onToggle
  };

  return (
    // The tree handles its keys on its root: every folder's key press bubbles here.
    <ul
      role="tree"
      aria-label={label}
      aria-describedby={describedBy}
      aria-busy={rootStale || undefined}
      onKeyDown={onKeyDown}
      onFocus={event => {
        const key = event.target?.dataset?.treeKey;
        if (key) setActiveKey(key);
      }}
      className={rootStale ? 'mt-1 opacity-70' : 'mt-1'}
    >
      <FolderLevel parentPath={[]} depth={1} dimmed={rootStale} context={context} />
    </ul>
  );
}
