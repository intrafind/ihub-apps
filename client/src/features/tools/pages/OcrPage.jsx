// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { buildApiUrl } from '../../../utils/runtimeBasePath';
import { openSseStream } from '../../../shared/utils/openSseStream';
import { apiClient } from '../../../api/client';
import { useEstimatedTokenCount } from '../../../shared/hooks/useEstimatedTokenCount.js';
import StatusBadge from '../../../shared/components/StatusBadge';
import ProgressBar from '../../../shared/components/ProgressBar';

const ACCEPTED_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/tiff',
  'image/webp'
]);
const ACCEPTED_EXTENSIONS = new Set(['pdf', 'jpg', 'jpeg', 'png', 'tiff', 'tif', 'webp']);

// Custom prompt is bounded by tokens (using the same estimator as the chat),
// not raw characters. Keep this in sync with MAX_PROMPT_TOKENS in
// server/routes/toolsService/ocrRoutes.js.
const MAX_PROMPT_TOKENS = 4096;

const OCR_MODES = [
  { value: 'full', label: 'Full VLM', description: 'Every page analyzed by AI (best quality)' },
  {
    value: 'smart',
    label: 'Smart',
    description: 'Auto-detect: skip AI for text-only pages (faster, cheaper)'
  },
  {
    value: 'text-only',
    label: 'Text Only',
    description: 'Extract embedded text only, no AI (fastest, free)'
  }
];

function isAcceptedFile(file) {
  if (ACCEPTED_TYPES.has(file.type)) return true;
  const ext = file.name.split('.').pop()?.toLowerCase();
  return ACCEPTED_EXTENSIONS.has(ext);
}

const TERMINAL_JOB_STATUSES = new Set(['completed', 'error', 'cancelled']);
/** Reconnect attempts for the progress stream (1s, 2s, 4s, 8s, 16s). */
const MAX_PROGRESS_RECONNECTS = 5;
const reconnectDelayMs = attempt => Math.min(16000, 1000 * 2 ** attempt);

function JobCard({ job, onCancel }) {
  const abortRef = useRef(null);
  const [progress, setProgress] = useState(job.progress || { current: 0, total: 0 });
  const [status, setStatus] = useState(job.status || 'queued');
  const [error, setError] = useState(job.error || null);

  useEffect(() => {
    if (TERMINAL_JOB_STATUSES.has(status)) return;

    // Progress frames are default (`message`) SSE events carrying
    // `{ progress?, status?, error? }`. Shared fetch-based transport so the
    // Bearer header / 401 refresh apply here too (no native EventSource).
    const progressUrl = buildApiUrl(`/tools-service/jobs/${job.jobId}/progress`);
    const ac = new AbortController();
    abortRef.current = ac;
    let terminal = false;
    let retryTimer = null;

    // The fetch-based stream is one-shot: a transient close before the job
    // finished reconnects with bounded backoff (the job keeps running server
    // side and the next frames catch the card up).
    const connect = attempt => {
      if (ac.signal.aborted || terminal) return;
      openSseStream(progressUrl, {
        signal: ac.signal,
        onEvent: (name, data) => {
          if (name !== 'message' || !data || typeof data !== 'object' || 'raw' in data) return;
          if (data.progress) setProgress(data.progress);
          if (data.status) setStatus(data.status);
          if (data.error) setError(data.error);

          if (TERMINAL_JOB_STATUSES.has(data.status)) {
            terminal = true;
            ac.abort();
            if (abortRef.current === ac) abortRef.current = null;
          }
        }
      })
        .then(() => {
          if (!terminal && !ac.signal.aborted) scheduleRetry(attempt);
        })
        .catch(err => {
          if (err.name === 'AbortError' || ac.signal.aborted) return;
          console.warn('OCR progress stream error:', err);
          scheduleRetry(attempt);
        });
    };
    const scheduleRetry = attempt => {
      if (attempt >= MAX_PROGRESS_RECONNECTS) {
        console.warn('OCR progress stream gave up reconnecting', job.jobId);
        if (abortRef.current === ac) abortRef.current = null;
        return;
      }
      retryTimer = setTimeout(() => connect(attempt + 1), reconnectDelayMs(attempt));
    };
    connect(0);

    return () => {
      if (retryTimer) clearTimeout(retryTimer);
      ac.abort();
      if (abortRef.current === ac) abortRef.current = null;
    };
  }, [job.jobId, status]);

  const handleDownload = () => {
    const downloadUrl = buildApiUrl(`/tools-service/jobs/${job.jobId}/download`);
    window.open(downloadUrl, '_blank');
  };

  const isProcessing = ['queued', 'processing', 'building'].includes(status);

  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-medium text-gray-900 dark:text-white truncate mr-2">
          {job.fileName}
        </span>
        <StatusBadge status={status} />
      </div>

      {isProcessing && progress.total > 0 && (
        <ProgressBar value={progress.current} max={progress.total} />
      )}

      {isProcessing && progress.total === 0 && (
        <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
          <div className="animate-spin rounded-full h-3 w-3 border-2 border-blue-600 border-t-transparent" />
          Analyzing PDF...
        </div>
      )}

      {status === 'error' && error && (
        <div className="text-sm text-red-600 dark:text-red-400 mt-1">{error}</div>
      )}

      <div className="flex gap-2 mt-2">
        {status === 'completed' && (
          <button
            onClick={handleDownload}
            className="px-3 py-1 text-xs bg-green-700 text-white rounded-sm hover:bg-green-800 transition-colors font-medium"
          >
            Download
          </button>
        )}
        {isProcessing && (
          <button
            onClick={() => onCancel(job.jobId)}
            className="px-3 py-1 text-xs bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300 rounded-sm hover:bg-red-200 dark:hover:bg-red-900/50 transition-colors font-medium"
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

export default function OcrPage() {
  const [files, setFiles] = useState([]);
  const [models, setModels] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [ocrMode, setOcrMode] = useState('full');
  const [debugMode, setDebugMode] = useState(false);
  const [status, setStatus] = useState('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [activeJobs, setActiveJobs] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef(null);

  const promptTokens = useEstimatedTokenCount(customPrompt, { debounceMs: 300 });
  const promptTooLong = promptTokens > MAX_PROMPT_TOKENS;

  // Fetch available models on mount
  useEffect(() => {
    apiClient
      .get('/tools-service/ocr/models')
      .then(res => {
        const data = res.data;
        setModels(data);
        const defaultModel =
          data.find(m => m.supportsVision) || data.find(m => m.isDefault) || data[0];
        if (defaultModel) setSelectedModel(defaultModel.id);
      })
      .catch(() => {
        // Silently fail - models dropdown will just be empty
      });
  }, []);

  const handleFileSelect = useCallback(selectedFiles => {
    const fileList = Array.isArray(selectedFiles) ? selectedFiles : [selectedFiles];
    const accepted = fileList.filter(f => f && isAcceptedFile(f));
    if (accepted.length === 0) return;

    setFiles(accepted);
    setStatus('idle');
    setErrorMessage('');
    setActiveJobs([]);
  }, []);

  const handleDrop = useCallback(
    e => {
      e.preventDefault();
      setDragOver(false);
      handleFileSelect(Array.from(e.dataTransfer.files));
    },
    [handleFileSelect]
  );

  const handleDragOver = useCallback(e => {
    e.preventDefault();
    setDragOver(true);
  }, []);

  const handleDragLeave = useCallback(e => {
    e.preventDefault();
    setDragOver(false);
  }, []);

  const startOcr = async () => {
    if (files.length === 0) return;
    if (promptTooLong) {
      setStatus('error');
      setErrorMessage(`Custom prompt must be at most ${MAX_PROMPT_TOKENS} tokens`);
      return;
    }
    setErrorMessage('');
    setStatus('uploading');

    try {
      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file);
      }
      if (selectedModel) formData.append('modelId', selectedModel);
      if (customPrompt.trim()) formData.append('prompt', customPrompt.trim());
      formData.append('ocrMode', ocrMode);
      if (debugMode) formData.append('debugMode', 'true');

      const response = await apiClient.post('/tools-service/ocr/process', formData, {
        timeout: 0,
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      const jobs = response.data?.items;
      setActiveJobs(jobs);
      setStatus('processing');
    } catch (err) {
      setStatus('error');
      setErrorMessage(err.response?.data?.detail || err.message || 'Failed to start OCR');
    }
  };

  const handleCancel = async jobId => {
    try {
      await apiClient.post(`/tools-service/jobs/${jobId}/_cancel`);
    } catch {
      // Job may already be done
    }
  };

  const handleReset = () => {
    setFiles([]);
    setStatus('idle');
    setErrorMessage('');
    setActiveJobs([]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const isProcessing = ['uploading', 'processing'].includes(status);
  const fileLabel =
    files.length === 1
      ? files[0].name
      : `${files.length} file${files.length !== 1 ? 's' : ''} selected`;
  const fileSize = files.reduce((sum, f) => sum + f.size, 0);

  return (
    <div className="max-w-2xl mx-auto p-6">
      <div className="flex items-center justify-between mb-2">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">AI OCR</h1>
        <Link to="/tools/jobs" className="text-sm text-blue-600 dark:text-blue-400 hover:underline">
          View all jobs
        </Link>
      </div>
      <p className="text-gray-600 dark:text-gray-400 mb-6">
        Upload scanned PDFs or images to extract text using AI vision. The text is embedded as a
        searchable layer in the resulting PDF.
      </p>

      {/* Model selector */}
      {models.length > 0 && ocrMode !== 'text-only' && (
        <div className="mb-4">
          <label
            htmlFor="model-select"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
          >
            AI Model
          </label>
          <select
            id="model-select"
            value={selectedModel}
            onChange={e => setSelectedModel(e.target.value)}
            disabled={isProcessing}
            className="w-full rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white px-3 py-2 text-sm focus:ring-2 focus:ring-action-ring focus:border-action-ring disabled:opacity-50"
          >
            {models.map(m => (
              <option key={m.id} value={m.id}>
                {typeof m.name === 'object' ? m.name.en || m.name[Object.keys(m.name)[0]] : m.name}
                {m.supportsVision ? ' (Vision)' : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      {/* OCR Mode selector */}
      <div className="mb-4">
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
          OCR Mode
        </label>
        <div className="flex gap-2">
          {OCR_MODES.map(mode => (
            <button
              key={mode.value}
              type="button"
              onClick={() => setOcrMode(mode.value)}
              disabled={isProcessing}
              className={`flex-1 px-3 py-2 text-sm rounded-lg border transition-colors disabled:opacity-50 ${
                ocrMode === mode.value
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300 font-medium'
                  : 'border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:border-blue-300'
              }`}
              title={mode.description}
            >
              {mode.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
          {OCR_MODES.find(m => m.value === ocrMode)?.description}
        </p>
      </div>

      {/* Advanced options */}
      <div className="mb-4">
        <button
          type="button"
          onClick={() => setShowAdvanced(!showAdvanced)}
          disabled={isProcessing}
          className="flex items-center gap-1 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200 transition-colors disabled:opacity-50"
        >
          <svg
            className={`h-4 w-4 transition-transform ${showAdvanced ? 'rotate-90' : ''}`}
            fill="none"
            viewBox="0 0 24 24"
            strokeWidth={2}
            stroke="currentColor"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
          </svg>
          Advanced Options
        </button>
        {showAdvanced && (
          <div className="mt-2 space-y-3">
            {ocrMode !== 'text-only' && (
              <div>
                <label
                  htmlFor="custom-prompt"
                  className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
                >
                  Custom OCR Prompt
                </label>
                <textarea
                  id="custom-prompt"
                  value={customPrompt}
                  onChange={e => setCustomPrompt(e.target.value)}
                  disabled={isProcessing}
                  rows={4}
                  placeholder="Leave empty to use the default prompt (handles tables, charts, diagrams, and mixed content)..."
                  className={`w-full rounded-lg border bg-white dark:bg-gray-800 text-gray-900 dark:text-white px-3 py-2 text-sm focus:ring-2 focus:border-action-ring disabled:opacity-50 resize-y ${
                    promptTooLong
                      ? 'border-red-500 focus:ring-red-500'
                      : 'border-gray-300 dark:border-gray-600 focus:ring-action-ring'
                  }`}
                />
                <div
                  className={`text-xs mt-1 text-right ${
                    promptTooLong
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}
                >
                  {promptTokens} / {MAX_PROMPT_TOKENS} tokens
                </div>
              </div>
            )}
            <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
              <input
                type="checkbox"
                checked={debugMode}
                onChange={e => setDebugMode(e.target.checked)}
                disabled={isProcessing}
                className="rounded-sm border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-action-ring"
              />
              Debug mode — add visible text pages
            </label>
          </div>
        )}
      </div>

      {/* File upload area */}
      <div
        className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors cursor-pointer ${
          dragOver
            ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
            : files.length > 0
              ? 'border-green-400 bg-green-50 dark:bg-green-900/20'
              : 'border-gray-300 dark:border-gray-600 hover:border-blue-400 dark:hover:border-blue-500'
        } ${isProcessing ? 'pointer-events-none opacity-60' : ''}`}
        role="button"
        tabIndex={isProcessing ? -1 : 0}
        aria-disabled={isProcessing || undefined}
        onClick={() => !isProcessing && fileInputRef.current?.click()}
        onKeyDown={e => {
          if (!isProcessing && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.jpg,.jpeg,.png,.tiff,.tif,.webp"
          multiple
          className="hidden"
          onChange={e => handleFileSelect(Array.from(e.target.files))}
        />

        {files.length > 0 ? (
          <div>
            <svg
              className="mx-auto h-10 w-10 text-green-500 mb-2"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
            <p className="font-medium text-gray-900 dark:text-white">{fileLabel}</p>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {(fileSize / 1024 / 1024).toFixed(2)} MB
            </p>
          </div>
        ) : (
          <div>
            <svg
              className="mx-auto h-10 w-10 text-gray-500 mb-2"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m6.75 12l-3-3m0 0l-3 3m3-3v6m-1.5-15H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
            <p className="text-gray-600 dark:text-gray-400">
              Drop files here or <span className="text-blue-600 dark:text-blue-400">browse</span>
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              PDF, JPEG, PNG, TIFF, or WebP — multiple files supported
            </p>
          </div>
        )}
      </div>

      {/* Action buttons */}
      <div className="mt-4 flex gap-3">
        {status === 'idle' && files.length > 0 && (
          <button
            onClick={startOcr}
            disabled={promptTooLong}
            className="px-4 py-2 bg-action text-white rounded-lg hover:bg-action-hover transition-colors font-medium text-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Start OCR
          </button>
        )}

        {(files.length > 0 || status !== 'idle') && !isProcessing && (
          <button
            onClick={handleReset}
            className="px-4 py-2 bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors font-medium text-sm"
          >
            Reset
          </button>
        )}
      </div>

      {/* Error */}
      {status === 'error' && errorMessage && (
        <div className="mt-4 text-sm text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg p-3">
          {errorMessage}
        </div>
      )}

      {/* Active jobs */}
      {activeJobs.length > 0 && (
        <div className="mt-6 space-y-3">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Jobs ({activeJobs.length})
          </h2>
          {activeJobs.map(job => (
            <JobCard key={job.jobId} job={job} onCancel={handleCancel} />
          ))}
        </div>
      )}
    </div>
  );
}
