// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { getLocalizedContent } from '../../../utils/localizeContent';
import Icon from '../../../shared/components/Icon';
import { useKeyboardNavigation } from '../../../shared/hooks/useKeyboardNavigation';
import { modelSupportsWebSearch } from '../webSearch';
import { matchesModelFilter, modelSupportsTools } from '../../../../../shared/modelCapabilities.js';
import {
  isRouterEntry,
  isTranscriptionModel,
  routerAvailableFor
} from '../../../utils/modelFiltering';
import useMyUsage, { mostUrgentBucket } from '../../../shared/hooks/useMyUsage';
import { formatTimeUntil, windowLabel } from '../../../shared/utils/usageFormat';
import { appHasToolBindings } from '../../../shared/utils/boundIntegrationRefs';

/**
 * Inline model selector component for next-gen chat input
 * Displays selected model with dropdown for quick model switching
 */
function ModelSelector({
  app,
  models,
  selectedModel,
  onModelChange,
  currentLanguage,
  disabled = false,
  // Why it is off (a turn runs): its title and, by `disabledReasonId`, its
  // accessible description while disabled.
  disabledReason = null,
  disabledReasonId,
  dropdownDirection = 'up', // 'up' or 'down' - controls where the dropdown opens
  // In the one-line composer the button is as tall as the toolbar's other
  // buttons on a phone too (36px, 40px from `sm`), so the toolbar row is as
  // tall as the text row above it.
  compact = false
}) {
  const { t } = useTranslation();
  const { bucketsForModel } = useMyUsage();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef(null);
  const menuRef = useRef(null);

  // The router ("Automatisch") only where its rollout mode lets it be chosen;
  // then the app's allowedModels, when it lists any.
  const offered = models.filter(
    model => !isRouterEntry(model) || routerAvailableFor(model, app?.id)
  );
  const availableModels =
    app?.allowedModels && app.allowedModels.length > 0
      ? offered.filter(model => app.allowedModels.includes(model.id))
      : offered;

  // Apply additional filters from settings
  let filteredModels = availableModels;

  // Filter by tools requirement (a transcription model uses no tools)
  if (appHasToolBindings(app)) {
    filteredModels = filteredModels.filter(
      model => isTranscriptionModel(model) || modelSupportsTools(model)
    );
  }

  // Apply model settings filter if specified
  if (app?.settings?.model?.filter) {
    const filter = app.settings.model.filter;
    filteredModels = filteredModels.filter(model => matchesModelFilter(model, filter));
  }

  /** Closes the model selector dropdown */
  const handleClose = useCallback(() => setIsOpen(false), []);

  /** Handles model selection via keyboard navigation */
  const handleSelect = useCallback(
    index => {
      const modelId = filteredModels[index]?.id;
      if (modelId) {
        onModelChange(modelId);
        setIsOpen(false);
      }
    },
    [filteredModels, onModelChange]
  );

  const { activeIndex } = useKeyboardNavigation(menuRef, {
    isActive: isOpen,
    onClose: handleClose,
    onSelect: handleSelect
  });

  // Get current selected model data
  const selectedModelData = filteredModels.find(m => m.id === selectedModel);
  const selectedModelName = selectedModelData
    ? getLocalizedContent(selectedModelData.name, currentLanguage)
    : t('appConfig.selectModel', 'Select Model');

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = event => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  const handleModelSelect = modelId => {
    onModelChange(modelId);
    setIsOpen(false);
  };

  // Don't render if disabled by app settings or if only one model available
  if (
    app?.disallowModelSelection ||
    app?.settings?.model?.enabled === false ||
    filteredModels.length <= 1
  ) {
    return null;
  }

  return (
    // `min-w-0` here and on the button: the bar next to it (voice mode, Send)
    // does not shrink, so on a 320 px phone the selector has to, or the Send
    // button is pushed out of the card.
    <div className="relative min-w-0" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => !disabled && setIsOpen(!isOpen)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            !disabled && setIsOpen(!isOpen);
          }
        }}
        disabled={disabled}
        className={`flex max-w-full items-center gap-2 px-3 ${compact ? 'py-2 sm:py-2.5' : 'py-2.5'} rounded-lg text-sm font-medium transition-colors ${
          disabled
            ? 'bg-gray-100 text-gray-600 cursor-not-allowed dark:bg-gray-700 dark:text-gray-300'
            : 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600'
        }`}
        title={(disabled && disabledReason) || t('appConfig.selectModel', 'Select Model')}
        aria-describedby={
          disabled && disabledReason && disabledReasonId ? disabledReasonId : undefined
        }
        aria-haspopup="menu"
        aria-expanded={isOpen}
      >
        <span className="min-w-0 max-w-[150px] truncate">{selectedModelName}</span>
        <Icon name={isOpen ? 'chevronUp' : 'chevronDown'} size="sm" className="shrink-0" />
      </button>

      {isOpen && !disabled && (
        <>
          {/* Scrim behind the mobile sheet. It needs its own onClick because it
              lives inside dropdownRef, so the document mousedown handler above
              never treats a tap on it as "outside". */}
          <div
            className="fixed inset-0 z-40 bg-black/40 sm:hidden"
            onClick={handleClose}
            aria-hidden="true"
          />
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={t('appConfig.selectModel', 'Select Model')}
            /* Below `sm` this is a full-width bottom sheet: anchoring a 20rem
               dropdown to a trigger that sits at the right end of the toolbar
               pushed it off the viewport, clipping every model name and
               description. Only side-specific radius/border utilities are used
               here — `sm:rounded-lg` / `sm:border` would sort before the mobile
               `rounded-t-2xl` / `border-t` and lose the override. */
            className={`fixed inset-x-0 bottom-0 z-50 max-h-[70vh] overflow-y-auto rounded-t-2xl border-t border-gray-200 bg-white shadow-lg dark:border-gray-700 dark:bg-gray-800 sm:absolute sm:inset-x-auto sm:left-0 sm:max-h-96 sm:w-80 sm:rounded-t-lg sm:rounded-b-lg sm:border-x sm:border-b ${
              dropdownDirection === 'down'
                ? 'sm:top-full sm:bottom-auto sm:mt-2'
                : 'sm:bottom-full sm:mb-2'
            }`}
          >
            <div className="p-2 pb-3 sm:pb-2">
              <div className="px-3 py-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
                {t('appConfig.selectModel', 'Select Model')}
              </div>
              {filteredModels.map((model, index) => {
                const name = getLocalizedContent(model.name, currentLanguage);
                // The model's own token budget, when it has one.
                const usageBucket = mostUrgentBucket(
                  bucketsForModel(model.id).filter(b => b.scope === 'model')
                );
                const router = isRouterEntry(model);
                const desc =
                  getLocalizedContent(model.description, currentLanguage) ||
                  (router
                    ? t(
                        'modelRouting.router.hint',
                        'Picks a model that may see how sensitive your chat is'
                      )
                    : '');
                const isSelected = model.id === selectedModel;
                // Web search apps mark each model: globe where web search
                // works with it, greyed out where it does not.
                const webSearch = modelSupportsWebSearch(app, model);

                return (
                  <button
                    key={model.id}
                    type="button"
                    role="menuitem"
                    tabIndex={index === activeIndex ? 0 : -1}
                    onClick={() => handleModelSelect(model.id)}
                    className={`w-full rounded-lg px-3 py-2.5 text-left transition-colors ${
                      isSelected
                        ? 'bg-indigo-50 dark:bg-indigo-900/20'
                        : 'hover:bg-gray-50 dark:hover:bg-gray-700 focus:bg-gray-50 dark:focus:bg-gray-700 focus:ring-2 focus:ring-indigo-500 focus:ring-inset'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        {/* Name on a single line and, on mobile, a single
                            description line: mixing one- and two-line
                            descriptions made row heights alternate between
                            58px and 74px, which read as random gaps. */}
                        <div
                          className={`truncate text-sm font-medium ${
                            isSelected
                              ? 'text-indigo-600 dark:text-indigo-400'
                              : 'text-gray-900 dark:text-gray-100'
                          }`}
                        >
                          {name}
                        </div>
                        {usageBucket && (
                          <div
                            className={`mt-0.5 text-xs font-medium ${
                              usageBucket.exceeded
                                ? 'text-red-600 dark:text-red-400'
                                : usageBucket.warning
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-gray-500 dark:text-gray-400'
                            }`}
                            data-testid="model-usage-badge"
                          >
                            {usageBucket.exceeded
                              ? t('usage.picker.exceeded', 'Limit reached · resets in {{until}}', {
                                  until: formatTimeUntil(usageBucket.resetAt, t)
                                })
                              : t('usage.picker.used', '{{percent}}% of {{window}} limit used', {
                                  percent: Math.round(usageBucket.percent),
                                  window: windowLabel(usageBucket.window, t).toLowerCase()
                                })}
                          </div>
                        )}
                        {router && (
                          /* The router picks the model per message: the chat
                             then names the model under each answer. */
                          <div className="mt-0.5 flex items-center gap-1 text-xs font-medium text-indigo-600 dark:text-indigo-400">
                            <Icon name="sparkles" size="xs" aria-hidden="true" />
                            {t('modelRouting.router.badge', 'Only models cleared for your chat')}
                          </div>
                        )}
                        {isTranscriptionModel(model) && (
                          /* Selecting one turns the chat into transcription:
                             audio and video in, the transcript as the answer. */
                          <div className="mt-0.5 text-xs font-medium text-indigo-600 dark:text-indigo-400">
                            {model.transcriptionMode === 'batch'
                              ? t('transcription.modelBadgeBatch', 'Transcription · whole file')
                              : t('transcription.modelBadgeLive', 'Transcription · live')}
                          </div>
                        )}
                        {desc && (
                          /* Mobile uses `truncate` (nowrap + ellipsis) rather
                             than line-clamp-1: an element with
                             `-webkit-line-clamp` inside a flex item keeps its
                             full unclamped height in WebKit, so a long
                             description showed one line of text followed by a
                             tall empty box. `truncate` is exactly one line in
                             every engine. From `sm` up two lines are allowed,
                             bounded by max-h so the same quirk cannot add
                             height there either. */
                          <div className="mt-0.5 truncate text-xs leading-4 text-gray-500 dark:text-gray-400 sm:max-h-8 sm:whitespace-normal sm:line-clamp-2">
                            {desc}
                          </div>
                        )}
                      </div>
                      {webSearch !== null && (
                        <span
                          className={`shrink-0 ${
                            webSearch
                              ? 'text-indigo-500 dark:text-indigo-400'
                              : 'text-gray-300 dark:text-gray-600'
                          }`}
                          title={
                            webSearch
                              ? t('websearch.modelSupported', 'Web search works with this model')
                              : t(
                                  'websearch.modelUnsupported',
                                  'Web search does not work with this model in this app'
                                )
                          }
                        >
                          <Icon name="globe-alt" size="sm" aria-hidden="true" />
                          <span className="sr-only">
                            {webSearch
                              ? t('websearch.modelSupported', 'Web search works with this model')
                              : t(
                                  'websearch.modelUnsupported',
                                  'Web search does not work with this model in this app'
                                )}
                          </span>
                        </span>
                      )}
                      {isSelected && (
                        <Icon
                          name="check"
                          size="sm"
                          className="text-indigo-600 dark:text-indigo-400 shrink-0"
                        />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default ModelSelector;
