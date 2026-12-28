// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useMemo, useEffect, useRef } from 'react';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import { markdownToHtml, isMarkdown } from '../../../utils/markdownUtils';
import {
  useWorkflowExecution,
  useElapsedTime,
  useTechnicalDetailsToggle,
  useDocumentTitleOverride
} from '../hooks';
import {
  HumanCheckpoint,
  ExecutionProgress,
  AppSelectionModal,
  ProgressBar,
  TechnicalDetailsToggle
} from '../components';
import RunResult from '../components/RunResult';
import RunFailureCard from '../components/RunFailureCard';
import RunStateBadge, { runStateLabel } from '../../../shared/components/RunStateBadge';
import ActionMenu from '../../../shared/components/ActionMenu';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { readableResultName, runResultsOf, workflowRunState } from '../utils/runResults';
import LoadingSpinner from '../../../shared/components/LoadingSpinner';
import RunPlan, { planSummaryOf } from '../components/RunPlan';
import LegacyChip from '../components/LegacyChip';
import NeedsAttentionCard from '../../chat/components/NeedsAttentionCard';
import Icon from '../../../shared/components/Icon';
import ConfirmDialog from '../../../shared/components/ConfirmDialog';
import MarkdownDownloadMenu from '../../../shared/components/MarkdownDownloadMenu';
import MarkdownViewer from '../../../shared/components/MarkdownViewer';
import { apiClient } from '../../../api/client';
import { invalidateChatsCache } from '../../../shared/hooks/useChats';
import { getDisplayableOutput } from '../utils/filterInternalFields';
import { ProjectInputValue } from '../components/ProjectInputField';
import { startFailureMessage } from '../utils/runFailure';
import { UNSAVED_WORKFLOW_ID, isTestExecution } from '../utils/workflowTest';
import { PROJECT_INPUT_TYPE } from '../utils/projectOptions';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import { writeClipboardText } from '../../../shared/utils/clipboard';

/** The Output setting of the end step an execution finished at, or ''. */
function endStepOutputSpec(state) {
  const completed = state?.completedNodes;
  const lastNodeId = Array.isArray(completed) ? completed[completed.length - 1] : undefined;
  const endStep = state?.data?._workflowDefinition?.nodes?.find(
    node => node.id === lastNodeId && node.type === 'end'
  );
  return typeof endStep?.config?.output === 'string' ? endStep.config.output.trim() : '';
}

/**
 * Helper to download content as a file
 */
const downloadAsFile = (content, filename, type = 'text/markdown') => {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};

/**
 * Helper to render a value (handles strings, objects, arrays)
 * Automatically renders markdown content as formatted HTML
 */
const renderValue = value => {
  if (typeof value === 'string') {
    // Check if the string contains markdown formatting
    if (isMarkdown(value)) {
      // markdownToHtml uses the shared markdown renderer with centralized sanitization.
      const html = markdownToHtml(value);
      return (
        <div
          className="prose dark:prose-invert max-w-none prose-headings:text-gray-900 dark:prose-headings:text-white prose-p:text-gray-700 dark:prose-p:text-gray-300 prose-a:text-indigo-600 dark:prose-a:text-indigo-400"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    // Plain text — render in a monospaced <pre> so ASCII art / box-drawing
    // characters stay aligned (LLMs don't always wrap them in code fences).
    // overflow-x-auto so very wide rows scroll instead of wrapping.
    return (
      <pre className="text-sm font-mono whitespace-pre bg-gray-50 dark:bg-gray-900 text-gray-800 dark:text-gray-200 p-3 rounded-sm overflow-x-auto">
        {value}
      </pre>
    );
  }
  if (typeof value === 'object') {
    return (
      <pre className="text-sm bg-gray-50 dark:bg-gray-900 p-3 rounded-sm overflow-auto">
        {JSON.stringify(value, null, 2)}
      </pre>
    );
  }
  return String(value);
};

/**
 * Truncation threshold for long string fields in accordion panels.
 * Fields exceeding this character count show a truncated preview with a toggle.
 */
const LONG_STRING_THRESHOLD = 500;

/**
 * Renders a workflow start-input value with sensible UX for the common
 * shapes (string, plain object, uploaded-file object, file array).
 * Uploaded files have shape { type:'document', fileName, content, fileSize, ... }
 * — showing the full `content` inline produces a wall of PDF text and dominates
 * the entire page. Instead we show a file chip with size info and let the user
 * expand it explicitly if they need to inspect the extracted text.
 */
function InputValueRenderer({ value, t }) {
  const [expanded, setExpanded] = useState({});

  const formatBytes = n => {
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  };

  const isFileLike = v =>
    v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    typeof v.fileName === 'string' &&
    (typeof v.content === 'string' || Array.isArray(v.pageImages));

  const renderFile = (file, key) => {
    const isExpanded = !!expanded[key];
    const contentLen = typeof file.content === 'string' ? file.content.length : 0;
    return (
      <div
        key={key}
        className="flex flex-col gap-1 rounded-sm border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 p-2"
      >
        <div className="flex items-center gap-2 text-sm">
          <Icon name="document" className="w-4 h-4 text-gray-500" />
          <span className="font-medium text-gray-900 dark:text-gray-100 break-all">
            {file.fileName}
          </span>
          <span className="text-xs text-gray-500 dark:text-gray-400">
            {file.fileType || file.displayType || file.type}
            {file.fileSize ? ` · ${formatBytes(file.fileSize)}` : ''}
            {contentLen ? ` · ${contentLen.toLocaleString()} chars` : ''}
          </span>
          {contentLen > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(prev => ({ ...prev, [key]: !isExpanded }))}
              className="ml-auto text-xs text-blue-600 dark:text-blue-400 hover:underline"
            >
              {isExpanded ? t('common.collapse', 'Collapse') : t('common.expand', 'Expand')}
            </button>
          )}
        </div>
        {isExpanded && contentLen > 0 && (
          <pre className="text-xs whitespace-pre-wrap break-all bg-white dark:bg-gray-800 p-2 rounded-sm max-h-96 overflow-auto">
            {file.content}
          </pre>
        )}
      </div>
    );
  };

  if (value === null || value === undefined) {
    return <span className="text-gray-500 italic">{t('common.empty', 'empty')}</span>;
  }
  if (typeof value === 'string') {
    if (value.length > LONG_STRING_THRESHOLD) {
      const isExpanded = !!expanded.__str;
      return (
        <div>
          <pre className="whitespace-pre-wrap wrap-break-word text-sm">
            {isExpanded ? value : value.slice(0, LONG_STRING_THRESHOLD) + '…'}
          </pre>
          <button
            type="button"
            onClick={() => setExpanded(prev => ({ ...prev, __str: !isExpanded }))}
            className="mt-1 text-xs text-blue-600 dark:text-blue-400 hover:underline"
          >
            {isExpanded
              ? t('common.showLess', 'Show less')
              : t('workflows.showMoreChars', 'Show {{count}} more', {
                  count: value.length - LONG_STRING_THRESHOLD
                })}
          </button>
        </div>
      );
    }
    return <span className="whitespace-pre-wrap wrap-break-word">{value}</span>;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-gray-500 italic">[]</span>;
    if (value.every(isFileLike)) {
      return (
        <div className="space-y-2">
          <div className="text-xs text-gray-500 dark:text-gray-400">
            {t('workflows.fileCount', '{{count}} file(s)', { count: value.length })}
          </div>
          {value.map((f, i) => renderFile(f, `f${i}`))}
        </div>
      );
    }
    const isExpanded = !!expanded.__arr;
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded(prev => ({ ...prev, __arr: !isExpanded }))}
          className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
        >
          {isExpanded
            ? t('common.collapse', 'Collapse')
            : t('common.expandArray', `Expand array ({{count}} items)`, { count: value.length })}
        </button>
        {isExpanded && (
          <pre className="mt-1 text-xs whitespace-pre-wrap break-all bg-gray-50 dark:bg-gray-900 p-2 rounded-sm max-h-96 overflow-auto">
            {JSON.stringify(value, null, 2)}
          </pre>
        )}
      </div>
    );
  }
  if (typeof value === 'object') {
    if (isFileLike(value)) return renderFile(value, 'f');
    const isExpanded = !!expanded.__obj;
    const keys = Object.keys(value);
    return (
      <div>
        <button
          type="button"
          onClick={() => setExpanded(prev => ({ ...prev, __obj: !isExpanded }))}
          className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
        >
          {isExpanded
            ? t('common.collapse', 'Collapse')
            : t('common.expandObject', `Expand object ({{count}} fields)`, { count: keys.length })}
        </button>
        {isExpanded && (
          <pre className="mt-1 text-xs whitespace-pre-wrap break-all bg-gray-50 dark:bg-gray-900 p-2 rounded-sm max-h-96 overflow-auto">
            {JSON.stringify(value, null, 2)}
          </pre>
        )}
      </div>
    );
  }
  return <span>{String(value)}</span>;
}

/**
 * Page for viewing and interacting with a single workflow execution.
 */
function WorkflowExecutionPage() {
  const { executionId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { t, i18n } = useTranslation();
  const acknowledgement = useAiAcknowledgement();
  const currentLanguage = i18n.language;
  const [showAppSelection, setShowAppSelection] = useState(false);
  /** @type {[Set<string>, Function]} Tracks which long string fields are fully shown */
  const [fullyShownFields, setFullyShownFields] = useState(new Set());
  /** @type {[Set<string>, Function]} Tracks fields with active "copied" feedback */
  const [copiedFields, setCopiedFields] = useState(new Set());

  const { user } = useAuth();
  const isAdmin = user?.permissions?.adminAccess === true;
  const [showTechnical] = useTechnicalDetailsToggle();
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState(null);
  const [runningAgain, setRunningAgain] = useState(false);
  const [chatWithResultsError, setChatWithResultsError] = useState(null);
  // { key, name, content } when a markdown field is opened in the viewer modal
  const [viewerField, setViewerField] = useState(null);
  // Items of a For each that failed: the result leaves them out, and says so.
  const [itemsMissing, setItemsMissing] = useState(null);

  const {
    state,
    loading,
    connected,
    error,
    respondToCheckpoint,
    cancelExecution,
    refetch,
    refetchResumed
  } = useWorkflowExecution(executionId);
  // The waiting steps the page last read the run again for (see RunPlan's onPlan).
  const askedForWaitingRef = useRef(null);
  const isPersonalWorkflow = /^uwf_[0-9a-f]+$/.test(state?.workflowId || '');

  const handleRestart = async () => {
    setRestartError(null);
    setRestarting(true);
    try {
      const restart = () => apiClient.post(`/workflows/executions/${executionId}/_restart`);
      // A restart starts AI work again: the AI-use notice has to be confirmed first (#3326).
      const done = acknowledgement
        ? await acknowledgement.runWithAcknowledgement(restart)
        : await restart();
      if (done) await refetchResumed();
    } catch (err) {
      setRestartError(startFailureMessage(err, t, { again: true }));
    } finally {
      setRestarting(false);
    }
  };

  // A new run of the workflow with the inputs of this one.
  const handleRunAgain = async () => {
    setRestartError(null);
    setRunningAgain(true);
    try {
      const start = () => apiClient.post(`/workflows/executions/${executionId}/_run-again`);
      const response = acknowledgement
        ? await acknowledgement.runWithAcknowledgement(start)
        : await start();
      if (response) {
        navigate(`/workflows/runs/${encodeURIComponent(response.data.executionId)}`, {
          state: location.state
        });
      }
    } catch (err) {
      setRestartError(startFailureMessage(err, t, { again: true }));
    } finally {
      setRunningAgain(false);
    }
  };

  const elapsed = useElapsedTime(state?.startedAt, state?.completedAt);

  const localizedName = state?.workflowName
    ? getLocalizedContent(state.workflowName, currentLanguage)
    : state?.workflowId;

  const titlePrefix = useMemo(() => {
    if (!state || !localizedName) return null;
    switch (state.status) {
      case 'running':
        return t('workflows.documentTitle.running', '● Running: {{name}}', { name: localizedName });
      case 'paused':
        return t('workflows.documentTitle.paused', '◔ {{name}}', { name: localizedName });
      case 'completed':
      case 'approved':
        return t('workflows.documentTitle.completed', '✓ {{name}}', { name: localizedName });
      case 'failed':
        return t('workflows.documentTitle.failed', '⚠ {{name}}', { name: localizedName });
      case 'cancelled':
      case 'rejected':
        return t('workflows.documentTitle.cancelled', '✕ {{name}}', { name: localizedName });
      default:
        return localizedName;
    }
  }, [state, localizedName, t]);

  useDocumentTitleOverride(titlePrefix);

  const announce = useAnnounce();
  // A question takes focus when the page opens on it, or when it follows the
  // person's own answer here; one that arrives while they read is announced.
  const answeredHereRef = useRef(false);
  const seenCheckpointRef = useRef(undefined);
  const [focusCheckpointId, setFocusCheckpointId] = useState(null);
  const checkpointId = state?.pendingCheckpoint?.id || null;
  useEffect(() => {
    if (!state) return;
    const firstLoad = seenCheckpointRef.current === undefined;
    if (checkpointId && checkpointId !== seenCheckpointRef.current) {
      if (firstLoad || answeredHereRef.current) {
        setFocusCheckpointId(checkpointId);
      } else {
        announce(
          t('workflows.checkpoint.arrived', 'Your answer is needed: {{question}}', {
            question: state.pendingCheckpoint.message || ''
          })
        );
      }
      answeredHereRef.current = false;
    }
    seenCheckpointRef.current = checkpointId;
  }, [state, checkpointId, announce, t]);

  // The state is said once, by the badge; a change of state is announced.
  const announcedStatusRef = useRef(null);
  useEffect(() => {
    if (!state?.status) return;
    const shown = workflowRunState(state);
    if (announcedStatusRef.current !== null && announcedStatusRef.current !== shown) {
      const label = runStateLabel(t, shown);
      if (label) announce(label);
    }
    announcedStatusRef.current = shown;
  }, [state, t, announce]);

  /**
   * Toggle whether a long string field is shown in full or truncated.
   * @param {string} fieldKey - The output field key to toggle
   */
  const toggleFullyShown = fieldKey => {
    setFullyShownFields(prev => {
      const next = new Set(prev);
      if (next.has(fieldKey)) {
        next.delete(fieldKey);
      } else {
        next.add(fieldKey);
      }
      return next;
    });
  };

  /**
   * Copy the stringified value of an output field to the clipboard.
   * Shows a brief "copied" indicator on the corresponding button.
   * @param {string} fieldKey - The output field key
   * @param {*} value - The value to copy (strings are copied as-is, objects are JSON-stringified)
   */
  const copyToClipboard = async (fieldKey, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    try {
      await writeClipboardText(text);
      setCopiedFields(prev => new Set(prev).add(fieldKey));
      setTimeout(() => {
        setCopiedFields(prev => {
          const next = new Set(prev);
          next.delete(fieldKey);
          return next;
        });
      }, 2000);
    } catch {
      // Fallback: clipboard API may not be available in all contexts
    }
  };

  const handleStartChatWithResults = async app => {
    setChatWithResultsError(null);
    const contextMessage = t(
      'workflows.chatWithResults.contextMessage',
      'Here are the results from the workflow "{{name}}":',
      { name: workflowName }
    );
    // The server creates the chat from the execution itself — a kept one, or a
    // temporary one for an `ephemeral` app or an installation without history.
    try {
      const start = () =>
        apiClient.post(`/workflows/executions/${executionId}/chat/${encodeURIComponent(app.id)}`, {
          contextMessage
        });
      const response = acknowledgement
        ? await acknowledgement.runWithAcknowledgement(start)
        : await start();
      setShowAppSelection(false);
      if (!response) return;
      invalidateChatsCache();
      navigate(`/apps/${app.id}/c/${response.data.chatId}`);
    } catch {
      setShowAppSelection(false);
      setChatWithResultsError(
        t('workflows.chatWithResults.failed', 'The chat could not be started. Please try again.')
      );
    }
  };

  const handleCancelClick = () => setShowCancelConfirm(true);
  const handleCancelConfirm = async () => {
    setShowCancelConfirm(false);
    await cancelExecution();
  };

  // Back returns to the list the run was opened from, with its filter.
  const fromTab = location.state?.from;
  const backTo =
    typeof fromTab === 'string' &&
    /^\/(agents|workflows|workflows\/runs)(\?show=[a-z]+)?$/.test(fromTab)
      ? fromTab
      : '/workflows';

  const handleExportState = () => {
    // Open the export endpoint in a new tab to trigger download
    const exportUrl = buildApiUrl(`workflows/executions/${executionId}/export`);
    window.open(exportUrl, '_blank');
  };

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <LoadingSpinner message={t('workflows.loadingExecution', 'Loading execution...')} />
      </div>
    );
  }

  if (error || !state) {
    return (
      <div className="container mx-auto px-4 py-8">
        <div className="text-center py-12">
          <Icon name="exclamation-triangle" className="w-16 h-16 mx-auto text-red-400 mb-4" />
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-2">
            {t('workflows.executionNotFound.title', 'Execution Not Found')}
          </h2>
          <p className="text-gray-500 dark:text-gray-400 mb-4">
            {error ||
              t('workflows.executionNotFound.description', 'This execution could not be found.')}
          </p>
          <button
            onClick={() => navigate(backTo)}
            className="bg-indigo-600 text-white px-4 py-2 rounded-lg hover:bg-indigo-700 transition-colors"
          >
            {t('workflows.backToWorkflows', 'Back to Workflows')}
          </button>
        </div>
      </div>
    );
  }

  const workflowName = state.workflowName
    ? getLocalizedContent(state.workflowName, currentLanguage)
    : state.workflowId;

  const isActive = state.status === 'running' || state.status === 'paused';
  const hasCheckpoint = !!state.pendingCheckpoint;
  const isV2 = state.engine === 'v2';
  // A test run is not started again: the editor starts a new test.
  const isTest = isTestExecution(state);
  const isDone = state.status === 'completed' || state.status === 'approved';
  // A run whose question waits for this person says so, even while its other
  // items go on (a For each asks for one item and keeps running the rest).
  const runState =
    state.pendingCheckpoint && state.status === 'running' ? 'waiting' : workflowRunState(state);

  // Short, stable identifier for filenames. Execution IDs are prefixed
  // `wf-exec-`, so slicing the raw ID yields the same suffix for every run.
  const shortExecId = state.executionId.replace(/^wf-exec-/, '').slice(0, 8) || state.executionId;
  const workflowSlug = (state.workflowId || 'workflow').replaceAll(/[^a-zA-Z0-9._-]/g, '_');
  const fileBase = `${workflowSlug}-${shortExecId}`;

  // What the run gives its person: a version 2 run its named results, a run of
  // the old engine the answer of the end step it finished at. Never the inputs.
  const resultEntries = runResultsOf(state);
  // A run of the old engine passes on more than its answer: shown folded, as data.
  const legacyOutput = isV2 ? {} : getDisplayableOutput(state.data);
  const legacyAnswerKey = /^[A-Za-z_]\w*$/.test(endStepOutputSpec(state))
    ? endStepOutputSpec(state)
    : 'output';
  const legacyMoreKeys = Object.keys(legacyOutput).filter(
    key => resultEntries.length === 0 || key !== legacyAnswerKey
  );

  // Start inputs: take user-provided values that were passed to the start node
  // (filtered to exclude both internal underscore keys and downstream outputs).
  const startInputVariables =
    state.data?._workflowDefinition?.nodes?.find(n => n.type === 'start')?.config?.inputVariables ||
    [];
  const startInputs = startInputVariables
    .map(v => {
      const value = state.data?.[v.name];
      if (value === undefined || value === null || value === '') return null;
      return { name: v.name, label: v.label, type: v.type, value };
    })
    .filter(Boolean);

  // Workflow-level model the user selected when starting (kept as a runtime override)
  const startedWithModel = state.data?._modelOverride;
  const workflowDefaultModel = state.data?._workflowDefinition?.config?.defaultModelId;

  // Why the run was cancelled; a run of the old engine has it in its history.
  const cancellationReason =
    state.cancelReason ||
    (state.history || []).find(h => h.type === 'workflow_cancelled')?.data?.reason;
  // Only a reason with a text is shown, never a code.
  const cancellationText = cancellationReason
    ? t(`workflows.cancelReason.${cancellationReason}`, '')
    : '';

  // The result shows once the run is over; a cancelled run shows what it wrote so far.
  const partial = state.status === 'cancelled';
  const showResult = isDone || state.status === 'rejected' || partial;
  const chatLink =
    typeof state.data?._chatId === 'string' && typeof state.data?._appId === 'string'
      ? `/apps/${encodeURIComponent(state.data._appId)}/c/${encodeURIComponent(state.data._chatId)}`
      : null;
  // The steps of an agent's plan have no workflow to edit.
  const editLink =
    (isAdmin || isPersonalWorkflow) &&
    state.workflowId &&
    state.workflowId !== UNSAVED_WORKFLOW_ID &&
    !state.planned
      ? isPersonalWorkflow
        ? `/workflows/mine/${encodeURIComponent(state.workflowId)}`
        : `/admin/workflows/${state.workflowId}/edit`
      : null;

  const renderFieldActions = (key, value) => {
    const isLongMarkdownLike =
      typeof value === 'string' &&
      (key.toLowerCase().includes('report') ||
        key.toLowerCase().includes('summary') ||
        isMarkdown(value) ||
        value.length > 200);
    const fieldFileBase = `${key}-${fileBase}`;
    return (
      <div className="flex items-center gap-1.5">
        <Button variant="ghost" size="sm" onClick={() => void copyToClipboard(key, value)}>
          <Icon name={copiedFields.has(key) ? 'check' : 'copy'} className="w-3 h-3" />
          {copiedFields.has(key)
            ? t('workflows.output.copied', 'Copied')
            : t('workflows.output.copy', 'Copy')}
        </Button>
        {isLongMarkdownLike && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setViewerField({ key, name: fieldFileBase, content: value })}
            >
              <Icon name="eye" className="w-3 h-3" />
              {t('workflows.output.view', 'View')}
            </Button>
            <MarkdownDownloadMenu content={value} name={fieldFileBase} />
          </>
        )}
      </div>
    );
  };

  const renderFieldContent = (key, value) => {
    if (typeof value !== 'string' || value.length <= LONG_STRING_THRESHOLD) {
      return renderValue(value);
    }
    const shown = fullyShownFields.has(key);
    return (
      <div>
        {renderValue(shown ? value : value.substring(0, LONG_STRING_THRESHOLD) + '...')}
        <button
          onClick={() => toggleFullyShown(key)}
          className="mt-2 text-sm font-medium text-primary-fg hover:underline"
        >
          {shown
            ? t('workflows.output.showLess', 'Show less')
            : t('workflows.output.showFull', 'Show full content')}
        </button>
      </div>
    );
  };

  const foldSteps = !isActive && resultEntries.length > 0;
  const totalSteps = state.data?._workflowDefinition?.nodes?.length || 0;
  const completedSteps = state.completedNodes?.length || 0;

  const menuItems = [
    editLink && {
      id: 'edit',
      label: t('workflows.editWorkflow', 'Edit workflow'),
      icon: 'pencil',
      onSelect: () => navigate(editLink)
    },
    {
      id: 'refresh',
      label: t('common.refresh', 'Refresh'),
      icon: 'arrow-path',
      onSelect: () => void refetch()
    },
    showTechnical && {
      id: 'export',
      label: t('workflows.exportState', 'Export execution state for debugging'),
      icon: 'download',
      onSelect: handleExportState
    }
  ].filter(Boolean);

  const sectionClass = 'rounded-xl border border-line bg-surface';
  const summaryClass =
    'cursor-pointer list-none flex items-center gap-2 px-4 py-3 text-sm font-medium text-fg';

  return (
    <div className="container mx-auto px-4 py-8">
      {/* Breadcrumb */}
      <nav className="mb-4">
        <Link to={backTo} className="text-primary-fg hover:underline flex items-center gap-1">
          <Icon name="arrow-left" className="w-4 h-4" aria-hidden="true" />
          {t('workflows.backToWorkflows', 'Back to Workflows')}
        </Link>
      </nav>

      {/* Header: the name, the state once, one main action and a menu for the rest. */}
      <header className={`${sectionClass} p-5 mb-6`}>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3 mb-2 flex-wrap">
              <h1 className="text-2xl font-bold text-fg-strong">{workflowName}</h1>
              <RunStateBadge state={runState} size="md" />
              {isTest && (
                <Badge tone="neutral" variant="outline">
                  {t('workflows.test.label', 'Test')}
                </Badge>
              )}
              {/* A run of the old engine keeps its own view, with the label the server sets. */}
              {state.engine === 'legacy' && <LegacyChip t={t} />}
              {isActive && (
                <span
                  className="inline-flex items-center gap-1 text-xs text-fg-muted"
                  title={connected ? 'Receiving live updates' : 'Reconnecting'}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      connected ? 'bg-success animate-pulse' : 'bg-fg-subtle'
                    }`}
                    aria-hidden="true"
                  />
                  {connected
                    ? t('workflows.live', 'Live')
                    : t('workflows.reconnecting', 'Reconnecting…')}
                </span>
              )}
            </div>

            {/* The old engine counts its nodes; a version 2 run shows its progress under Steps. */}
            {!isV2 && isActive && (
              <div className="mb-2">
                <ProgressBar
                  status={state.status}
                  completedCount={completedSteps}
                  totalCount={totalSteps}
                  elapsedFormatted={elapsed.formatted}
                />
              </div>
            )}

            <p className="text-sm text-fg-muted" data-testid="run-meta">
              {[
                state.startedAt &&
                  t('workflows.run.startedAt', 'Started {{time}}', {
                    time: new Date(state.startedAt).toLocaleString(currentLanguage, {
                      dateStyle: 'medium',
                      timeStyle: 'short'
                    })
                  }),
                elapsed.formatted &&
                  (state.completedAt
                    ? t('workflows.run.took', 'took {{duration}}', {
                        duration: elapsed.formatted
                      })
                    : t('workflows.run.runningFor', 'running for {{duration}}', {
                        duration: elapsed.formatted
                      })),
                showTechnical && `${state.executionId.slice(0, 16)}…`
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {chatLink && (
              <Button as={Link} to={chatLink} variant={isActive ? 'secondary' : 'primary'}>
                <Icon name="chat-bubble-left-right" className="w-4 h-4" aria-hidden="true" />
                {t('workflows.run.backToChat', 'Back to chat')}
              </Button>
            )}
            {isActive && (
              <Button variant="secondary" onClick={handleCancelClick}>
                <Icon name="x-mark" className="w-4 h-4" aria-hidden="true" />
                {t('workflows.run.cancel', 'Cancel run')}
              </Button>
            )}
            <ActionMenu
              label={t('workflows.run.more', 'More actions for this run')}
              items={menuItems}
              testId="run-actions"
            />
          </div>
        </div>
        {chatWithResultsError && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {chatWithResultsError}
          </p>
        )}
      </header>

      <div className="space-y-6">
        {/* Checkpoint takeover: when paused for input, the checkpoint is the page. */}
        {hasCheckpoint && (
          <div id="active-checkpoint">
            <HumanCheckpoint
              key={state.pendingCheckpoint.id}
              checkpoint={state.pendingCheckpoint}
              onRespond={async response => {
                answeredHereRef.current = true;
                return respondToCheckpoint(response);
              }}
              takeFocus={state.pendingCheckpoint.id === focusCheckpointId}
              displayData={state.pendingCheckpoint?.displayData}
            />
          </div>
        )}

        {/* A step may have taken effect before the server stopped: its owner chooses what happens. */}
        {isV2 && state.needsAttention && (
          <NeedsAttentionCard
            runId={executionId}
            headingLevel={2}
            takeFocus
            onRunAgain={refetch}
            revision={`${state.status}:${state.updatedAt || ''}`}
          />
        )}

        {/* How a run ended that did not end well: why, and what can be done. */}
        {state.status === 'failed' && !state.needsAttention && (
          <RunFailureCard
            failure={state.failure}
            message={
              state.errors?.length > 0
                ? state.errors.at(-1)?.message || String(state.errors.at(-1)?.code || '')
                : null
            }
            onResume={
              !isTest &&
              state.mayRestart !== false &&
              ((state.currentNodes || []).length > 0 || (state.failedNodes || []).length > 0)
                ? handleRestart
                : null
            }
            resuming={restarting}
            onRunAgain={state.mayRunAgain ? handleRunAgain : null}
            runningAgain={runningAgain}
            error={restartError}
          />
        )}
        {(state.status === 'cancelled' || state.status === 'rejected') && (
          <section
            className="rounded-xl border border-line bg-surface-muted p-4"
            data-testid="run-stopped"
          >
            <p className="flex items-center gap-2 font-medium text-fg">
              <Icon
                name={state.status === 'rejected' ? 'x-circle' : 'stop-circle'}
                className="w-5 h-5"
                aria-hidden="true"
              />
              {state.status === 'rejected'
                ? t('workflows.rejectedMessage', 'Workflow was rejected')
                : t('workflows.cancelledMessage', 'Workflow was cancelled')}
            </p>
            {cancellationText && (
              <p className="mt-2 text-sm text-fg-secondary">
                {t('workflows.cancelledReason', 'Reason')}:{' '}
                <span className="font-medium">{cancellationText}</span>
              </p>
            )}
            {/* Resume: the engine refuses a run its person cancelled */}
            {!isTest &&
              state.status === 'cancelled' &&
              state.mayRestart !== false &&
              cancellationReason !== 'user_cancelled' &&
              cancellationReason !== 'user_requested' && (
                <Button
                  className="mt-3"
                  variant="secondary"
                  size="sm"
                  loading={restarting}
                  onClick={handleRestart}
                >
                  <Icon name="play" className="w-4 h-4" aria-hidden="true" />
                  {restarting
                    ? t('workflows.resuming', 'Resuming…')
                    : t('workflows.resume', 'Resume from last step')}
                </Button>
              )}
            {restartError && <p className="mt-2 text-sm text-danger">{restartError}</p>}
          </section>
        )}

        {/* The result first: what the person ran the workflow for. */}
        {showResult && resultEntries.length > 0 && (
          <RunResult
            entries={resultEntries}
            executionId={executionId}
            fileBase={fileBase}
            partial={partial}
            missing={itemsMissing}
            showTechnical={showTechnical}
            onAsk={isDone ? () => setShowAppSelection(true) : undefined}
          />
        )}
        {isDone && isV2 && resultEntries.length === 0 && (
          <p
            className={`${sectionClass} p-4 text-sm text-fg-secondary`}
            data-testid="run-no-result"
          >
            {t(
              'workflows.result.none',
              'This run finished without a result to show. Its steps are below.'
            )}
          </p>
        )}

        {/* The steps: open while the run runs, one line once it is over. */}
        {isV2 ? (
          <RunPlan
            // A run that ends while watched folds its steps too: the result comes first.
            key={foldSteps ? 'folded' : 'open'}
            runId={executionId}
            folded={foldSteps}
            onPlan={plan => {
              const { itemsFailed, itemsTotal } = planSummaryOf(plan);
              setItemsMissing(itemsFailed > 0 ? { failed: itemsFailed, total: itemsTotal } : null);
              // A step waits for an answer the page has not heard of: the
              // pause came before the stream was connected. Read the run
              // again, once per waiting step, so its question shows.
              const waiting = (plan?.steps || [])
                .filter(step => step.status === 'waiting')
                .map(step => step.id)
                .join(',');
              if (waiting && !hasCheckpoint && askedForWaitingRef.current !== waiting) {
                askedForWaitingRef.current = waiting;
                void refetch();
              }
            }}
            version={`${state.status}:${state.updatedAt || ''}:${(state.completedNodes || []).length}`}
          />
        ) : isActive && !hasCheckpoint ? (
          <ExecutionProgress state={state} nodes={state.data?._workflowDefinition?.nodes || []} />
        ) : (
          // Open unless a result comes first: a run that failed or has no result shows its steps.
          <details
            key={foldSteps ? 'folded' : 'open'}
            open={!foldSteps}
            className={`${sectionClass} group`}
            data-testid="run-legacy-steps"
          >
            <summary className={summaryClass}>
              <Icon
                name="chevron-down"
                className="w-4 h-4 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
              {hasCheckpoint ? t('workflows.sofar', 'So far') : t('workflows.plan.title', 'Steps')}
            </summary>
            <div className="border-t border-line-subtle">
              <ExecutionProgress
                state={state}
                nodes={state.data?._workflowDefinition?.nodes || []}
              />
            </div>
          </details>
        )}

        {/* What the person gave the run */}
        {startInputs.length > 0 && (
          <details className={`${sectionClass} group`} data-testid="run-inputs">
            <summary className={summaryClass}>
              <Icon
                name="chevron-down"
                className="w-4 h-4 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
              {t('workflows.run.inputs', 'What you gave')}
            </summary>
            <dl className="space-y-3 border-t border-line-subtle p-4">
              {startInputs.map(input => (
                <div key={input.name}>
                  <dt className="text-xs font-medium text-fg-muted">
                    {input.label
                      ? getLocalizedContent(input.label, currentLanguage) || input.name
                      : input.name}
                  </dt>
                  <dd className="mt-1 text-sm text-fg">
                    {input.type === PROJECT_INPUT_TYPE && typeof input.value === 'string' ? (
                      <ProjectInputValue projectId={input.value} />
                    ) : (
                      <InputValueRenderer value={input.value} t={t} />
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </details>
        )}

        {/* A run of the old engine: what else its end step passed on. */}
        {showResult && legacyMoreKeys.length > 0 && (
          <details className={`${sectionClass} group`} data-testid="run-more-data">
            <summary className={summaryClass}>
              <Icon
                name="chevron-down"
                className="w-4 h-4 transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
              {t('workflows.output.additionalData', 'Additional data')}
            </summary>
            <div className="space-y-4 border-t border-line-subtle p-4">
              {legacyMoreKeys.map(key => (
                <div key={key}>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <h3 className="font-medium text-fg-secondary">{readableResultName(key)}</h3>
                    {renderFieldActions(key, legacyOutput[key])}
                  </div>
                  {renderFieldContent(key, legacyOutput[key])}
                </div>
              ))}
            </div>
          </details>
        )}

        {/* Technical details: counts, model and tokens, and the whole output as JSON. */}
        {showTechnical && (
          <section className={`${sectionClass} p-4`} data-testid="run-technical">
            <h2 className="text-sm font-semibold text-fg mb-3">
              {t('workflows.run.technical', 'Technical details')}
            </h2>
            <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
              <div>
                <dt className="text-xs text-fg-muted">
                  {t('workflows.nodesExecuted', 'Executed')}
                </dt>
                <dd className="text-fg tabular-nums">
                  {state.data?.nodeInvocations || state.completedNodes?.length || 0}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-fg-muted">{t('workflows.active', 'Active')}</dt>
                <dd className="text-fg tabular-nums">{state.currentNodes?.length || 0}</dd>
              </div>
              <div>
                <dt className="text-xs text-fg-muted">{t('workflows.failed', 'Failed')}</dt>
                <dd
                  className={`tabular-nums ${state.failedNodes?.length ? 'text-danger' : 'text-fg'}`}
                >
                  {state.failedNodes?.length || 0}
                </dd>
              </div>
              {(startedWithModel || workflowDefaultModel) && (
                <div>
                  <dt className="text-xs text-fg-muted">{t('workflows.modelUsed', 'Model')}</dt>
                  <dd className="text-fg break-all">
                    {startedWithModel || workflowDefaultModel}
                    {!startedWithModel && (
                      <span className="ml-1 text-xs text-fg-muted">
                        ({t('workflows.workflowDefault', 'workflow default')})
                      </span>
                    )}
                  </dd>
                </div>
              )}
              {state.data?.executionMetrics?.totalTokens?.total > 0 && (
                <div>
                  <dt className="text-xs text-fg-muted">
                    {t('workflows.totalTokens', 'Total Tokens')}
                  </dt>
                  <dd className="text-fg tabular-nums">
                    {state.data.executionMetrics.totalTokens.total.toLocaleString()}
                  </dd>
                </div>
              )}
            </dl>
            {showResult && (
              <Button
                className="mt-4"
                variant="secondary"
                size="sm"
                onClick={() =>
                  downloadAsFile(
                    JSON.stringify(isV2 ? state.results || {} : legacyOutput, null, 2),
                    `${fileBase}-output.json`,
                    'application/json'
                  )
                }
              >
                <Icon name="download" className="w-4 h-4" aria-hidden="true" />
                {t('workflows.downloadJson', 'Download JSON')}
              </Button>
            )}
          </section>
        )}

        <div className="flex justify-end">
          <TechnicalDetailsToggle />
        </div>
      </div>

      {/* App selection modal for "Ask about this result" */}
      <AppSelectionModal
        isOpen={showAppSelection}
        onClose={() => setShowAppSelection(false)}
        onSelect={handleStartChatWithResults}
      />

      {/* Full-screen markdown viewer (download menu lives in its header) */}
      {viewerField && (
        <MarkdownViewer
          content={viewerField.content}
          name={viewerField.name}
          onClose={() => setViewerField(null)}
        />
      )}

      {/* Confirm dialog for cancelling the workflow */}
      <ConfirmDialog
        isOpen={showCancelConfirm}
        title={t('workflows.confirmCancel.title', 'Cancel this workflow?')}
        message={t(
          'workflows.confirmCancel.message',
          "The workflow will stop running. You can't resume it after cancelling."
        )}
        confirmLabel={t('workflows.confirmCancel.confirm', 'Yes, cancel')}
        denyLabel={t('workflows.confirmCancel.deny', 'Keep running')}
        danger
        onConfirm={handleCancelConfirm}
        onDeny={() => setShowCancelConfirm(false)}
      />
    </div>
  );
}

export default WorkflowExecutionPage;
