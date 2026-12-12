// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { ERROR_TEXT_CLASS, PRIMARY_TINT_CLASS } from './toneClasses';
import { childNodeOf } from '../contract';
import { pathKeyOf } from '../hooks/useIFinderFolderTree';

/** Indentation of one folder level, in pixels. */
const LEVEL_INDENT_PX = 16;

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
      const expandable = item.hasChildren === true;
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
 * One level of the tree: the folders inside `parentPath`, each with its own
 * level when it is open.
 */
function FolderLevel({ parentPath, depth, context }) {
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
      context={context}
    />
  ));
}

/**
 * One folder: a `treeitem` row named "Hosting, 37 documents" (its chevron, a
 * mouse shortcut for → and ←, its icon, name and count; a click on the row
 * chooses the folder), the note while its subfolders load or after they
 * failed, and its subfolders as a `group` while it is open.
 *
 * The `treeitem` is the row only, with the `group` beside it in a
 * presentational `li` and tied to it by `aria-owns` (the structure of the APG
 * navigation tree view example): a `treeitem` that held its subfolders would
 * hold their names and counts in its own text too, which its accessible name
 * does not say (axe `label-content-name-mismatch`).
 */
function FolderNode({ item, path, depth, position, setSize, context }) {
  const { t, i18n } = useTranslation();
  const { tree, tabStopKey, selectedNode, register, onChoose, onToggle } = context;
  const groupId = useId();
  const noteId = useId();
  const key = pathKeyOf(path);
  const expandable = item.hasChildren === true;
  const expanded = expandable && tree.isExpanded(path);
  const level = expandable ? tree.levelOf(path) : null;
  const selected = samePath(path, selectedNode);
  const loading = expanded && level.status === 'loading' && level.items.length === 0;
  const failed = !expanded && level?.status === 'error';
  const grouped = expanded && level.items.length > 0;
  const noteIndent = { paddingLeft: `${depth * LEVEL_INDENT_PX + 28}px` };

  return (
    <li role="none">
      {/* The treeitem is the interactive element; its keys are handled by the tree. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
      <div
        ref={element => register(key, element)}
        role="treeitem"
        data-tree-key={key}
        tabIndex={key === tabStopKey ? 0 : -1}
        aria-label={t('ifinderBrowser.facets.value', { label: item.label, count: item.count })}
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
          <span
            data-tree-toggle
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg-tertiary hover:text-fg"
          >
            <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size="xs" aria-hidden="true" />
          </span>
        ) : (
          <span className="h-5 w-5 shrink-0" aria-hidden="true" />
        )}
        <Icon
          name={expanded ? 'folder-open' : 'folder'}
          size="sm"
          aria-hidden="true"
          className="shrink-0 text-fg-tertiary"
        />
        <span className="min-w-0 flex-1 truncate" title={item.label}>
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
        <ul id={groupId} role="group">
          <FolderLevel parentPath={path} depth={depth + 1} context={context} />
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
 * | → | a closed folder opens; its subfolders load once (with counts) and focus moves to the first one. An open folder: focus to its first subfolder |
 * | ← | an open folder closes; else focus to the folder it is in |
 * | Home / End | first / last folder on screen |
 * | Enter / Space | the folder becomes the filter (the results reload, with or without a query) |
 * | a character | the next folder on screen whose name starts with it |
 *
 * A click on a folder chooses it; a click on its chevron opens or closes it.
 * The chosen folder is `aria-selected`. Folder names are the server's and
 * render as text.
 *
 * @param {Object} props
 * @param {string} props.label - The facet's label, the tree's accessible name.
 * @param {string} [props.describedBy] - Id of the caption "Counts include subfolders".
 * @param {ReturnType<typeof import('../hooks/useIFinderFolderTree').useIFinderFolderTree>} props.tree
 * @param {string[]|null} props.selectedNode - The chosen folder's path.
 * @param {(node: string[]) => void} props.onSelect - A folder was chosen (not called for the
 *   chosen one again).
 * @returns {JSX.Element|null} `null` while the top level has no folder.
 */
export default function IFinderTree({ label, describedBy, tree, selectedNode, onSelect }) {
  const elementsRef = useRef(new Map());
  const [activeKey, setActiveKey] = useState(null);
  /** The folder opened with →: focus goes to its first subfolder once it is there. */
  const pendingChildFocusRef = useRef(null);

  const folders = visibleFoldersOf(tree);
  const byKey = new Map(folders.map((folder, index) => [folder.key, { folder, index }]));
  const selectedKey = selectedNode ? pathKeyOf(selectedNode) : null;
  let tabStopKey = folders[0]?.key ?? null;
  if (activeKey && byKey.has(activeKey)) tabStopKey = activeKey;
  else if (selectedKey && byKey.has(selectedKey)) tabStopKey = selectedKey;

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

  const onKeyDown = event => {
    const currentKey = event.target?.dataset?.treeKey;
    const entry = currentKey ? byKey.get(currentKey) : null;
    if (!entry) return;
    const { folder, index } = entry;
    // Any other key than → ends a wait for subfolders: the user has moved on.
    pendingChildFocusRef.current = null;
    let handled = true;
    switch (event.key) {
      case 'ArrowDown':
        if (index < folders.length - 1) focusKey(folders[index + 1].key);
        break;
      case 'ArrowUp':
        if (index > 0) focusKey(folders[index - 1].key);
        break;
      case 'Home':
        focusKey(folders[0].key);
        break;
      case 'End':
        focusKey(folders[folders.length - 1].key);
        break;
      case 'ArrowRight':
        if (!folder.expandable) break;
        if (folder.expanded && folders[index + 1]?.parentKey === folder.key) {
          focusKey(folders[index + 1].key);
        } else {
          pendingChildFocusRef.current = folder.key;
          tree.expand(folder.path);
        }
        break;
      case 'ArrowLeft':
        if (folder.expanded) tree.collapse(folder.path);
        else if (folder.parentKey) focusKey(folder.parentKey);
        break;
      case 'Enter':
      case ' ':
        onChoose(folder.path);
        break;
      default:
        handled = false;
        if (isTypeAheadKey(event)) {
          const wanted = event.key.toLocaleLowerCase();
          for (let step = 1; step <= folders.length; step += 1) {
            const candidate = folders[(index + step) % folders.length];
            if (candidate.label.toLocaleLowerCase().startsWith(wanted)) {
              focusKey(candidate.key);
              handled = true;
              break;
            }
          }
        }
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const context = { tree, tabStopKey, selectedNode, register, onChoose, onToggle };

  return (
    // The tree handles its keys on its root: every folder's key press bubbles here.
    <ul
      role="tree"
      aria-label={label}
      aria-describedby={describedBy}
      onKeyDown={onKeyDown}
      onFocus={event => {
        const key = event.target?.dataset?.treeKey;
        if (key) setActiveKey(key);
      }}
      className="mt-1"
    >
      <FolderLevel parentPath={[]} depth={1} context={context} />
    </ul>
  );
}
