// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  addProjectMembers,
  fetchProject,
  fetchProjectShareTargets,
  fetchUserAppShareTargets,
  setUserAppMembers
} from '../../../../api';
import { getLocalizedContent } from '../../../../utils/localizeContent';
import { buildPath } from '../../../../utils/runtimeBasePath';
import PromptShareDialog from '../../../prompts/components/PromptShareDialog';
import { userAppErrorCode, userAppErrorMessage } from './userAppErrors';
import { membersToShares, sharesToMembers } from './userAppForm';
import {
  linkedProjectIdsOfApp,
  projectMembersToAdd,
  projectShareBlocker
} from './userAppProjectSharing';
import { writeClipboardText } from '../../../../shared/utils/clipboard';

const LINK_BUTTON_CLASS =
  'inline-flex items-center gap-1 rounded-md border border-gray-300 dark:border-gray-600 px-3 py-1.5 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700';

/**
 * The address of the chat of an app, as a colleague opens it: the origin of
 * this window plus the path under the base path of the installation.
 *
 * @param {string} appId
 * @returns {string}
 *
 * @example
 * userAppLink('uap_3f9c…'); // → 'https://ihub.example/ihub/apps/uap_3f9c…'
 */
export function userAppLink(appId) {
  const path = buildPath(`/apps/${encodeURIComponent(appId)}`);
  return new URL(path, window.location.origin).href;
}

/** The share targets as the share dialog reads them. */
const loadTargets = async query => {
  const targets = await fetchUserAppShareTargets({ q: query });
  return {
    // The audiences the settings allow. An answer without `allowed` lists only
    // the allowed kinds, so the search stays and finds nothing for the others.
    allowed: {
      user: targets.allowed?.user ?? true,
      group: targets.allowed?.group ?? true,
      everyone: targets.everyone === true
    },
    users: targets.users,
    groups: targets.groups
  };
};

/**
 * Saves the shares of the dialog as the member list of the app, on the
 * revision of the app the page holds: a member list someone else changed in
 * the meantime is not overwritten (409 `ETAG_MISMATCH`). On that answer
 * `onConflict` lets the page read the app again, so the next save carries the
 * current revision.
 *
 * The ticked linked projects are shared first, with the same people and
 * groups as "Can use": nobody gets the app without its documents. Each one is
 * added to the members stored at that moment (`POST …/members/_add`), so a
 * change someone made since the dialog read the project stays. They are shared
 * one after the other: a project that cannot be shared stops the save before
 * the app changes and says which one; the projects shared before it stay
 * shared, and saving again skips the people they already have.
 */
const saveMembersOf =
  (app, onConflict, { projects = [], allowed = {}, projectError } = {}) =>
  async (appId, shares) => {
    for (const project of projects) {
      const { added } = projectMembersToAdd(project, shares, allowed);
      if (added.length === 0) continue;
      try {
        await addProjectMembers(project.id, added);
      } catch (error) {
        throw projectError(project, error);
      }
    }
    try {
      return await setUserAppMembers(appId, sharesToMembers(shares), { revision: app.revision });
    } catch (error) {
      if (userAppErrorCode(error) === 'ETAG_MISMATCH') onConflict?.();
      throw error;
    }
  };

/** A failed project share, as the dialog's error line says it. */
class ProjectShareError extends Error {
  constructor(name, cause) {
    super(name);
    this.projectName = name;
    this.cause = cause;
  }
}

/** The error line of the dialog; a conflict says what saving again does. */
const shareErrorMessage = (error, t) => {
  if (error instanceof ProjectShareError) {
    return t('userApps.share.projects.failed', {
      name: error.projectName,
      reason: userAppErrorMessage(error.cause, t)
    });
  }
  return userAppErrorCode(error) === 'ETAG_MISMATCH'
    ? t('userApps.share.changed')
    : userAppErrorMessage(error, t);
};

/**
 * The linked projects of an app, loaded for its share dialog, and which of
 * them the caller ticked to share along. Each starts ticked when it can be
 * shared.
 *
 * @param {Object} app
 * @returns {{loading: boolean, entries: Array<{id: string, name: string, project: Object|null,
 *   blocker: string|null}>, allowed: Object, selected: Set<string>,
 *   toggle: (id: string, on: boolean) => void}}
 */
function useLinkedProjects(app) {
  const { i18n } = useTranslation();
  const ids = linkedProjectIdsOfApp(app);
  const key = ids.join(',');
  // `key` names the projects the state was loaded for.
  const [state, setState] = useState({ key: '', entries: [], allowed: {} });
  const [selected, setSelected] = useState(() => new Set());
  // The names the app's view gives its projects, for a project the caller cannot open; they only
  // label the entries, so a new list of them does not load the projects again.
  const namesRef = useRef(new Map());
  namesRef.current = new Map(
    (app.capabilities || []).map(entry => [String(entry.id), entry.name || ''])
  );

  useEffect(() => {
    const wanted = key ? key.split(',') : [];
    if (wanted.length === 0) return undefined;
    let live = true;
    const names = namesRef.current;
    const nameOf = (id, project) =>
      getLocalizedContent(project?.name, i18n.language) ||
      getLocalizedContent(names.get(`project:${id}`), i18n.language) ||
      id;
    const load = async () => {
      try {
        const [projects, targets] = await Promise.all([
          Promise.all(wanted.map(id => fetchProject(id).catch(() => null))),
          fetchProjectShareTargets('').catch(() => null)
        ]);
        if (!live) return;
        // Without the audiences projects may reach, nothing is shared: the lookup failing does
        // not mean every audience is allowed.
        const entries = wanted.map((id, index) => {
          const project = projects[index];
          const blocker = targets?.allowed ? projectShareBlocker(project) : 'unavailable';
          return { id, name: nameOf(id, project), project, blocker };
        });
        setState({ key: wanted.join(','), entries, allowed: targets?.allowed || {} });
        setSelected(new Set(entries.filter(entry => !entry.blocker).map(entry => entry.id)));
      } catch {
        // Nothing could be read: every project is offered as one that cannot be shared from here,
        // so a save shares the app only.
        if (!live) return;
        setState({
          key: wanted.join(','),
          entries: wanted.map(id => ({
            id,
            name: nameOf(id, null),
            project: null,
            blocker: 'missing'
          })),
          allowed: {}
        });
        setSelected(new Set());
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, [key, i18n.language]);

  const toggle = useCallback((id, on) => {
    setSelected(previous => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  // An app that links no project (any more, say after a reload on a conflict) offers nothing and
  // shares nothing; one whose projects changed waits for them. What an earlier load left behind
  // never counts.
  if (!key) return { loading: false, entries: [], allowed: {}, selected: new Set(), toggle };
  if (state.key !== key) return { loading: true, entries: [], allowed: {}, selected, toggle };
  return { loading: false, entries: state.entries, allowed: state.allowed, selected, toggle };
}

/**
 * The linked projects under the share list: a tick per project the caller can
 * share, saying how many of the people and groups above it adds, and a line
 * for each one they cannot share.
 *
 * @param {object} props
 * @param {ReturnType<typeof useLinkedProjects>} props.linked
 * @param {Object[]} props.shares - The shares as they are being edited.
 * @returns {JSX.Element|null}
 */
function LinkedProjectsOffer({ linked, shares }) {
  const { t } = useTranslation();
  if (!linked.loading && linked.entries.length === 0) return null;
  return (
    <fieldset className="mt-4 border-t border-gray-200 dark:border-gray-700 pt-3">
      <legend className="text-sm font-medium text-gray-900 dark:text-gray-100">
        {t('userApps.share.projects.title')}
      </legend>
      <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
        {t('userApps.share.projects.help')}
      </p>
      {linked.loading ? (
        <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
          {t('userApps.share.projects.loading')}
        </p>
      ) : (
        <ul className="mt-2 space-y-2">
          {linked.entries.map(entry => {
            if (entry.blocker) {
              return (
                <li key={entry.id} className="text-xs text-gray-600 dark:text-gray-300">
                  {t(`userApps.share.projects.blocked.${entry.blocker}`, { name: entry.name })}
                </li>
              );
            }
            const { added, skipped } = projectMembersToAdd(entry.project, shares, linked.allowed);
            const inputId = `share-project-${entry.id}`;
            return (
              <li key={entry.id} className="flex items-start gap-2">
                <input
                  id={inputId}
                  type="checkbox"
                  className="mt-1"
                  checked={linked.selected.has(entry.id)}
                  onChange={e => linked.toggle(entry.id, e.target.checked)}
                  aria-describedby={`${inputId}-effect`}
                />
                <div className="text-sm">
                  <label htmlFor={inputId} className="text-gray-900 dark:text-gray-100">
                    {t('userApps.share.projects.alsoShare', { name: entry.name })}
                  </label>
                  <p id={`${inputId}-effect`} className="text-xs text-gray-500 dark:text-gray-400">
                    {added.length > 0
                      ? t('userApps.share.projects.adds', { count: added.length })
                      : t('userApps.share.projects.upToDate')}
                    {skipped.some(item => item.type === 'everyone')
                      ? ` ${t('userApps.share.projects.noEveryone')}`
                      : ''}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}

/**
 * "Copy link" with its confirmation. Nobody is notified when an app is shared
 * with them, so the link is how the owner tells colleagues; it opens the app
 * only for people who may use it.
 *
 * @param {object} props
 * @param {string} props.appId
 * @returns {JSX.Element}
 */
function CopyLinkButton({ appId }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await writeClipboardText(userAppLink(appId));
      setCopied(true);
    } catch {
      // Without clipboard access nothing was copied, and nothing says it was.
      setCopied(false);
    }
  }, [appId]);
  return (
    <span className="mt-3 flex flex-wrap items-center gap-2">
      <button type="button" onClick={copy} className={LINK_BUTTON_CLASS}>
        {t('userApps.share.copyLink')}
      </button>
      <span role="status">{copied ? t('userApps.share.linkCopied') : ''}</span>
    </span>
  );
}

/**
 * Who a personal app is shared with: the share dialog of the prompt library
 * with the calls and texts of personal apps. People, groups and, where the
 * settings allow it, everyone signed in, each as "Can use" or "Can edit". The
 * list replaces the stored one on save.
 *
 * Mount it only while open, and only for an app whose member list the caller
 * may read (owner, "Can edit").
 *
 * @param {object} props
 * @param {object} props.app - The app as the server answered it (`id`, `members`).
 * @param {string} props.name - The name of the app in the reader's language.
 * @param {() => void} props.onClose
 * @param {(app: object) => void} props.onSaved - The app after the member change.
 * @param {() => void} [props.onConflict] - Someone changed the app since the page read
 *   it; the page reads it again.
 * @returns {JSX.Element}
 */
function UserAppShareDialog({ app, name, onClose, onSaved, onConflict }) {
  const { t } = useTranslation();
  const linked = useLinkedProjects(app);
  const projects = linked.entries
    .filter(entry => !entry.blocker && linked.selected.has(entry.id))
    .map(entry => entry.project);
  const projectNames = new Map(linked.entries.map(entry => [entry.id, entry.name]));
  return (
    <PromptShareDialog
      // The title names the app; the line under it would repeat the name.
      prompt={{ id: app.id, name: '', shares: membersToShares(app.members) }}
      onClose={onClose}
      onSaved={onSaved}
      fetchTargets={loadTargets}
      saveShares={saveMembersOf(app, onConflict, {
        projects,
        allowed: linked.allowed,
        projectError: (project, error) =>
          new ProjectShareError(projectNames.get(project.id) || project.id, error)
      })}
      errorMessage={shareErrorMessage}
      Extra={LinkedProjectsOffer}
      extraProps={{ linked }}
      // Until the linked projects are read, a save would share the app without them.
      saveBlocked={linked.loading}
      labels={{
        title: t('userApps.share.title', { name }),
        private: t('userApps.share.private'),
        // The names of the two roles and of "everyone" as personal apps use them everywhere.
        canUse: t('userApps.share.role.user'),
        canEdit: t('userApps.share.role.editor'),
        everyone: t('userApps.share.everyone'),
        help: (
          <>
            {t('userApps.share.help')}
            <CopyLinkButton appId={app.id} />
          </>
        )
      }}
    />
  );
}

export default UserAppShareDialog;
