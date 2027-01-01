// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useMemo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '../../../api/client';
import { fetchModels } from '../../../api/endpoints/models';
import { useAiAcknowledgement } from '../../../shared/hooks/useAiAcknowledgement';
import {
  invalidFieldsOf,
  missingFieldsOf,
  offersModelChoice,
  startDataOf,
  startFieldsOf,
  startValuesOf
} from '../utils/workflowStart';
import { startFailureMessage } from '../utils/runFailure';
import { withOriginals } from '../utils/workflowOriginals';

/**
 * The start form of a workflow: what was filled in, what is missing, and the
 * start itself. Shown by `WorkflowStartFields`, in the start dialog
 * (`StartWorkflowModal`) and in a new chat (`WorkflowStartForm`).
 *
 * @param {Object} params
 * @param {Object|null} params.workflow - Workflow definition to start
 * @param {boolean} params.isOpen - Whether the form shows; its values are seeded when it opens
 * @param {(data: Object) => void} params.onStarted - Receives the answer of the start request
 * @param {(initialData: Object) => Promise<{data: Object}>} [params.startRequest] - Starts the
 *   run; without it the admin workflow route `/workflows/{id}/execute` is called
 * @param {boolean} [params.modelChoice=true] - Whether a legacy workflow offers the choice of a
 *   model; a chat has its own
 * @param {Object} [params.inputs] - Start data the form opens with, to edit it
 * @returns {Object} The form, for `WorkflowStartFields`, with `start()` and `reset()`
 */
export function useWorkflowStartForm({
  workflow,
  isOpen,
  onStarted,
  startRequest,
  modelChoice = true,
  inputs
}) {
  const { t, i18n } = useTranslation();
  const acknowledgement = useAiAcknowledgement();
  const currentLanguage = i18n.language;

  const [initialData, setInitialData] = useState({});
  const [selectedModel, setSelectedModel] = useState('');
  const [availableModels, setAvailableModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const fieldElementsRef = useRef({});

  // A checkbox starts as the run would take it, the default of its input: the
  // values are seeded each time the dialog opens for a workflow
  const openFor = isOpen ? workflow : null;
  const [seededFor, setSeededFor] = useState(null);
  if (openFor !== seededFor) {
    setSeededFor(openFor);
    if (openFor) setInitialData(startValuesOf(openFor, inputs));
  }

  // The fields of the start node (legacy) or of the Start step (version 2)
  const inputVariables = useMemo(() => startFieldsOf(workflow), [workflow]);

  // Only a legacy workflow with prompt nodes reads a chosen model
  const hasAgentNodes = useMemo(
    () => modelChoice && offersModelChoice(workflow),
    [modelChoice, workflow]
  );

  // Get allowed models from workflow config or use all available
  const allowedModels = useMemo(() => {
    if (!workflow?.allowedModels || workflow.allowedModels.length === 0) {
      return availableModels;
    }
    return availableModels.filter(m => workflow.allowedModels.includes(m.id));
  }, [workflow?.allowedModels, availableModels]);

  // Fetch available models when modal opens
  useEffect(() => {
    if (isOpen && hasAgentNodes && availableModels.length === 0) {
      setLoadingModels(true);
      fetchModels()
        .then(models => {
          // Filter to only enabled models
          const enabledModels = (models || []).filter(m => m.enabled !== false);
          setAvailableModels(enabledModels);

          // Set default model if workflow has a preferred model
          if (workflow?.preferredModel) {
            setSelectedModel(workflow.preferredModel);
          } else {
            // Or use the first default model
            const defaultModel = enabledModels.find(m => m.default);
            if (defaultModel) {
              setSelectedModel(defaultModel.id);
            }
          }
        })
        .catch(err => {
          console.error('Failed to fetch models:', err);
        })
        .finally(() => {
          setLoadingModels(false);
        });
    }
  }, [isOpen, hasAgentNodes, availableModels.length, workflow?.preferredModel]);

  // Check if any required fields are missing
  // judged on the data as it is sent: a blank text or blank lines count as missing
  const missingRequired = useMemo(
    () => missingFieldsOf(inputVariables, startDataOf(workflow, initialData)),
    [inputVariables, workflow, initialData]
  );

  const handleFieldChange = (fieldName, value) => {
    setInitialData(prev => ({
      ...prev,
      [fieldName]: value
    }));
    setError(null);
    if (fieldErrors[fieldName]) {
      setFieldErrors(prev => {
        const next = { ...prev };
        delete next[fieldName];
        return next;
      });
    }
  };

  const handleStart = async () => {
    // Validate required fields with inline per-field errors
    const invalid = invalidFieldsOf(inputVariables, startDataOf(workflow, initialData));
    if (missingRequired.length > 0 || invalid.length > 0) {
      const requiredMessage = t('workflows.startModal.fieldRequired', 'This field is required');
      const errors = {};
      missingRequired.forEach(v => {
        errors[v.name] = requiredMessage;
      });
      invalid.forEach(v => {
        errors[v.name] = t(
          'workflows.startModal.invalidJson',
          'Enter valid JSON: an object or a list.'
        );
      });
      setFieldErrors(errors);
      setError(null);

      // Scroll the first invalid field into view and focus it
      const first = inputVariables.find(v => errors[v.name]);
      const node = fieldElementsRef.current[first.name];
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const input = node.querySelector('input, select, textarea');
        input?.focus();
      }
      return;
    }

    setSubmitting(true);
    setError(null);
    setFieldErrors({});

    try {
      // Include model selection in initial data if selected
      const values = await withOriginals(workflow, startDataOf(workflow, initialData));
      const dataToSend = selectedModel ? { ...values, _modelOverride: selectedModel } : values;

      const start = () =>
        startRequest
          ? startRequest(dataToSend)
          : apiClient.post(`/workflows/${workflow.id}/execute`, {
              initialData: dataToSend,
              options: {
                checkpointOnNode: true,
                // The run asks its questions in the language it was started in.
                language: currentLanguage
              }
            });
      // The AI-use notice has to be confirmed before an LLM run starts (#3326).
      const response = acknowledgement
        ? await acknowledgement.runWithAcknowledgement(start)
        : await start();
      if (!response) return;

      onStarted(response.data);
    } catch (err) {
      console.error('Failed to start workflow:', err);
      setError(startFailureMessage(err, t));
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setInitialData({});
    setSelectedModel('');
    setError(null);
    setFieldErrors({});
  };

  return {
    values: initialData,
    setValues: setInitialData,
    fields: inputVariables,
    fieldErrors,
    fieldElementsRef,
    error,
    setError,
    submitting,
    setFieldValue: handleFieldChange,
    hasAgentNodes,
    allowedModels,
    loadingModels,
    selectedModel,
    setSelectedModel,
    start: handleStart,
    reset
  };
}
