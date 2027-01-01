// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  forwardRef,
  useImperativeHandle
} from 'react';
import { useTranslation } from 'react-i18next';
import Fuse from 'fuse.js';
import { apiClient } from '../../../api/client';
import { fetchUserWorkflows } from '../../../api/endpoints/userWorkflows';
import { fetchAgents } from '../../../api';
import { handoffTargets } from '../../agents/components/HandoffDialog';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import useFeatureFlags from '../../../shared/hooks/useFeatureFlags';

const NO_INTEGRATIONS = [];

/**
 * Inline suggestion dropdown for @mention autocomplete: the app's workflows,
 * from the integrations picker (#2923) its integrations, and the agents the
 * chat can be handed over to.
 * No input field — focus stays in the parent textarea.
 * The parent passes a `query` string (text typed after '@') and
 * forwards keyboard events via the imperative ref.
 * Only fetches workflows if the workflows feature is enabled.
 *
 * @param {Object} props
 * @param {boolean} props.isOpen - Whether the dropdown is visible
 * @param {string} props.query - Current search query (text after '@')
 * @param {Function} props.onClose - Close the dropdown
 * @param {Function} props.onSelect - Called with the workflow's id and its list item when selected
 * @param {Object} props.app - Current app configuration (to filter by its workflows)
 * @param {Array<{id: string, name: string, description?: string, on: boolean}>} [props.integrations]
 *   The integrations of the picker; picking one switches it on in this chat
 * @param {(id: string) => void} [props.onSelectIntegration]
 * @param {boolean} [props.agentsEnabled] - Offer the agents the chat can be handed over to
 * @param {(id: string) => void} [props.onSelectAgent] - Hand the chat over to this agent
 */
const WorkflowMentionSearch = forwardRef((props, ref) => {
  const {
    isOpen,
    query,
    onClose,
    onSelect,
    app,
    integrations = NO_INTEGRATIONS,
    onSelectIntegration,
    agentsEnabled = false,
    onSelectAgent
  } = props;
  const { t, i18n } = useTranslation();
  const [workflowItems, setWorkflows] = useState([]);
  const [agentItems, setAgentItems] = useState([]);
  const [results, setResults] = useState([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const fuseRef = useRef(null);
  const listRef = useRef(null);
  const featureFlags = useFeatureFlags();

  // Determine which workflow IDs are available for this app
  const appWorkflowIds = Array.isArray(app?.workflows) ? app.workflows : [];

  const fetchAndFilter = useCallback(async () => {
    // Don't fetch if workflows feature is disabled
    if (!featureFlags.isEnabled('workflows', true) || appWorkflowIds.length === 0) {
      setWorkflows([]);
      return;
    }

    try {
      const response = await apiClient.get('/workflows');
      const allWorkflows = response.data?.items ?? [];

      const available = allWorkflows
        .filter(w => appWorkflowIds.includes(w.id))
        // Only show workflows the user can actually trigger from chat (must
        // have chatIntegration.enabled). Human-checkpoint nodes ARE supported
        // now — the chat renders an inline checkpoint UI when the workflow
        // pauses for input.
        .filter(w => w.enabled !== false && w.chatIntegration?.enabled)
        .map(w => ({
          ...w,
          localizedName: getLocalizedContent(w.name, i18n.language),
          localizedDescription: getLocalizedContent(w.description, i18n.language)
        }));

      // The person's own workflows and those shared with them to use. They
      // start in every app that offers workflows.
      let personal = [];
      if (featureFlags.isEnabled('userWorkflows', false)) {
        try {
          const mine = await fetchUserWorkflows('all');
          personal = (mine?.items ?? [])
            .filter(w => w.permissions?.canRun)
            .map(w => ({
              id: w.id,
              kind: 'personal',
              scope: w.scope,
              localizedName: getLocalizedContent(w.name, i18n.language),
              localizedDescription: getLocalizedContent(w.description, i18n.language)
            }));
        } catch {
          // A person who may not hold personal workflows sees the others only.
        }
      }

      setWorkflows([...available, ...personal]);
    } catch (err) {
      console.error('Failed to load workflows for @mention:', err);
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [i18n.language, app?.id, featureFlags]);

  // The integrations come first: they are what `@` most often reaches for.
  const workflows = useMemo(
    () => [
      ...integrations.map(integration => ({
        id: integration.id,
        kind: 'integration',
        on: integration.on,
        localizedName: integration.name,
        localizedDescription: integration.description || ''
      })),
      ...workflowItems,
      ...agentItems
    ],
    [integrations, workflowItems, agentItems]
  );
  useEffect(() => {
    fuseRef.current = new Fuse(workflows, {
      keys: ['localizedName', 'localizedDescription', 'id'],
      threshold: 0.4
    });
  }, [workflows]);
  const pick = item => {
    if (item.kind === 'integration') onSelectIntegration?.(item.id);
    else if (item.kind === 'agent') onSelectAgent?.(item.id);
    else onSelect(item.id, item);
  };

  // The agents the chat can be handed over to, once per opening.
  const fetchAgentItems = useCallback(async () => {
    if (!agentsEnabled) {
      setAgentItems([]);
      return;
    }
    try {
      const { items } = await fetchAgents();
      setAgentItems(
        handoffTargets(items).map(agent => ({
          id: agent.id,
          kind: 'agent',
          localizedName: getLocalizedContent(agent.name, i18n.language) || agent.id,
          localizedDescription: getLocalizedContent(agent.goal, i18n.language) || ''
        }))
      );
    } catch {
      // Without the list, `@` offers what else there is.
      setAgentItems([]);
    }
  }, [agentsEnabled, i18n.language]);

  // Fetch workflows when dropdown opens
  useEffect(() => {
    if (isOpen) {
      setSelectedIndex(0);
      fetchAndFilter();
      fetchAgentItems();
    }
  }, [isOpen, fetchAndFilter, fetchAgentItems]);

  // Filter results when query changes
  useEffect(() => {
    if (!isOpen) return;
    if (!query.trim()) {
      setResults(workflows);
      setSelectedIndex(0);
      return;
    }
    if (fuseRef.current) {
      const searchResults = fuseRef.current.search(query).map(r => r.item);
      setResults(searchResults.slice(0, 8));
      setSelectedIndex(0);
    }
  }, [query, isOpen, workflows]);

  // Scroll selected item into view
  useEffect(() => {
    if (!listRef.current || results.length === 0) return;
    const selectedElement = listRef.current.children[selectedIndex];
    if (selectedElement) {
      selectedElement.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedIndex, results]);

  // Expose keyboard handler via ref so parent can forward events
  useImperativeHandle(ref, () => ({
    handleKeyDown(e) {
      if (!isOpen || results.length === 0) {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
          return true;
        }
        return false;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(prev => Math.min(prev + 1, results.length - 1));
        return true;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(prev => Math.max(prev - 1, 0));
        return true;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (results[selectedIndex]) {
          e.preventDefault();
          pick(results[selectedIndex]);
          return true;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return true;
      }
      return false;
    }
  }));

  if (!isOpen) return null;

  return (
    <div className="absolute bottom-full left-0 right-0 mb-1 z-50">
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg border border-gray-200 dark:border-gray-700 max-w-md overflow-hidden">
        <div className="px-3 py-1.5 text-xs text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700">
          {query ? `@${query}` : '@'}
        </div>
        <ul ref={listRef} className="max-h-48 overflow-y-auto">
          {results.length === 0 && (
            <li className="p-3 text-xs text-gray-500 text-center">
              {workflows.length === 0
                ? t('mentions.empty', 'Nothing to mention here')
                : t('mentions.noResults', 'No results')}
            </li>
          )}
          {results.map((wf, idx) => (
            <li
              key={`${wf.kind || 'workflow'}-${wf.id}`}
              className={`px-3 py-2 cursor-pointer text-sm border-b border-gray-100 dark:border-gray-700 last:border-b-0 hover:bg-gray-50 dark:hover:bg-gray-700 ${
                idx === selectedIndex ? 'bg-indigo-50 dark:bg-indigo-900/30' : ''
              }`}
              onMouseDown={e => {
                e.preventDefault(); // Prevent textarea blur
                pick(wf);
              }}
              onMouseEnter={() => setSelectedIndex(idx)}
            >
              <div className="flex items-center gap-2">
                <Icon
                  name={
                    wf.kind === 'integration'
                      ? 'link'
                      : wf.kind === 'agent'
                        ? 'sparkles'
                        : wf.kind === 'personal'
                          ? 'user'
                          : 'cog'
                  }
                  size="sm"
                  className="text-indigo-500 shrink-0"
                />
                <div className="min-w-0">
                  <div className="font-medium text-gray-900 dark:text-gray-100 truncate">
                    {wf.localizedName || wf.id}
                  </div>
                  {(wf.kind === 'integration' ||
                    wf.kind === 'personal' ||
                    wf.kind === 'agent' ||
                    wf.localizedDescription) && (
                    <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                      {wf.kind === 'agent'
                        ? t('mentions.agent', 'Agent · hand this chat over')
                        : wf.kind === 'integration'
                          ? wf.on
                            ? t('mentions.integrationOn', 'Integration · on in this chat')
                            : t('mentions.integrationOff', 'Integration · switch on for this chat')
                          : wf.kind === 'personal'
                            ? [
                                wf.scope === 'mine'
                                  ? t('mentions.myWorkflow', 'My workflows')
                                  : t('mentions.sharedWorkflow', 'Shared with you'),
                                wf.localizedDescription
                              ]
                                .filter(Boolean)
                                .join(' · ')
                            : wf.localizedDescription}
                    </div>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
});

WorkflowMentionSearch.displayName = 'WorkflowMentionSearch';

export default WorkflowMentionSearch;
