// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { overrideLines } from '../utils/guardrailText';
import Icon from '../../../shared/components/Icon';
import useFocusTrap from '../../../shared/hooks/useFocusTrap';
import {
  exportChatToFormat,
  generateJSON,
  generateJSONL,
  getExportErrorMessage
} from '../utils/chatExport';
import { useUIConfig } from '../../../shared/contexts/UIConfigContext';
import { resolveTranslationRefs } from '../../../utils/translationRefs';
import { getLocalizedContent } from '../../../utils/localizeContent';
import { usePlatformConfig } from '../../../shared/contexts/PlatformConfigContext';
import { fetchDocumentTemplateChoices } from '../../../api/endpoints/exports';
import { writeClipboardText } from '../../../shared/utils/clipboard';

// Formats whose content can be copied to the clipboard as plain text. Binary
// formats (pdf, docx, xlsx, pptx) and the styled HTML document can only be
// downloaded, so the Copy button is disabled when one of those is selected.
const COPYABLE_FORMATS = new Set(['txt', 'markdown', 'json', 'jsonl']);

/**
 * A user message with the mark of the content guardrails the person overruled
 * to send it, written under its text.
 *
 * @param {Object} message
 * @param {Function} t
 * @param {string} language
 * @returns {Object}
 */
function withGuardrailNote(message, t, language) {
  if (message?.role !== 'user' || !message.guardrailOverrides?.length) return message;
  const lines = overrideLines(t, language, message.guardrailOverrides);
  if (lines.length === 0 || typeof message.content !== 'string') return message;
  return { ...message, content: `${message.content}\n\n_${lines.join(' ')}_` };
}

function ExportDialog({
  isOpen,
  onClose,
  messages = [],
  settings = {},
  appId,
  chatId,
  isSingleMessage = false,
  // `Map` of the chat's source addresses (`verifiedLinkMap`): in HTML and PDF exports,
  // links in answers to anything else become text. Defaults to the messages' own sources.
  verifiedLinks = null
}) {
  const { t, i18n } = useTranslation();
  const { uiConfig } = useUIConfig();
  const currentLanguage = i18n.language || 'en';

  const [selectedFormat, setSelectedFormat] = useState('pdf');
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState(null);
  const [copied, setCopied] = useState(false);

  const dialogRef = useRef(null);

  useFocusTrap(dialogRef, {
    isActive: isOpen,
    returnFocusOnDeactivate: true
  });

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = event => {
      if (event.key === 'Escape' && !isExporting) {
        event.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isExporting, onClose]);

  // PDF-specific configuration, starting from the platform's defaults
  // (`platform.pdfExport`).
  const { platformConfig } = usePlatformConfig();
  const pdfDefaults = platformConfig?.pdfExport || {};
  const [pdfConfig, setPdfConfig] = useState(() => ({
    template: ['default', 'professional', 'minimal'].includes(pdfDefaults.defaultTemplate)
      ? pdfDefaults.defaultTemplate
      : 'default',
    watermark: {
      text:
        pdfDefaults.watermark?.enabled === false
          ? ''
          : resolveTranslationRefs(
              pdfDefaults.watermark?.text ?? t('product.name', 'iHub Apps'),
              t
            ),
      position: ['bottom-right', 'bottom-left', 'bottom-center'].includes(
        pdfDefaults.watermark?.position
      )
        ? pdfDefaults.watermark.position
        : 'bottom-right',
      opacity: Number(pdfDefaults.watermark?.opacity) || 0.5
    }
  }));

  // Document templates (Admin → Document templates): the company's designs.
  // The app's own template, or else the default template, is preselected;
  // an app that pins one exports only with it.
  const [documentTemplates, setDocumentTemplates] = useState({ templates: [], pinned: null });
  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    fetchDocumentTemplateChoices({ language: currentLanguage, appId })
      .then(result => {
        if (!active) return;
        setDocumentTemplates(result);
        const preferred = result.pinned || result.templates.find(t => t.default)?.id;
        if (preferred) setPdfConfig(prev => ({ ...prev, template: preferred }));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isOpen, appId, currentLanguage]);

  if (!isOpen) return null;

  const pinnedTemplate = documentTemplates.templates.find(
    template => template.id === documentTemplates.pinned
  );

  const canCopySelectedFormat = COPYABLE_FORMATS.has(selectedFormat);

  const buildMeta = () => ({
    model: settings.model,
    style: settings.style,
    outputFormat: settings.outputFormat,
    variables: settings.variables
  });

  const getAppName = () => {
    const title = uiConfig?.title
      ? resolveTranslationRefs(getLocalizedContent(uiConfig.title, currentLanguage), t).trim()
      : '';
    return title || t('product.name', 'iHub Apps');
  };

  // Helper functions to generate content for copying
  const generateTextContent = messages => {
    return messages
      .filter(m => !m.isGreeting)
      .map(m => {
        const role = m.role === 'user' ? 'User' : 'Assistant';
        const timestamp = m.timestamp ? new Date(m.timestamp).toLocaleString() : '';
        let text = `[${role}]`;
        if (timestamp) {
          text += ` - ${timestamp}`;
        }
        text += '\n' + '-'.repeat(50) + '\n';
        text += (m.content || '') + '\n';
        return text;
      })
      .join('\n');
  };

  const generateMarkdownContent = messages => {
    return messages
      .filter(m => !m.isGreeting)
      .map(m => `**${m.role}**: ${m.content || ''}`)
      .join('\n\n');
  };

  const handleCopy = async () => {
    setCopied(false);
    setExportError(null);

    // The Copy button is disabled for non-copyable formats; this guard keeps
    // the handler safe if it is ever invoked programmatically.
    if (!canCopySelectedFormat) {
      setExportError(
        t(
          'pages.appChat.export.copyNotSupported',
          'Copy not supported for this format. Please use download instead.'
        )
      );
      return;
    }

    try {
      const kept = messages.filter(m => !m.isGreeting);
      // A document export writes the mark of a message sent despite a content
      // guardrail under it, as the chat shows it; JSON keeps it as data.
      const filteredMessages =
        selectedFormat === 'json' || selectedFormat === 'jsonl'
          ? kept
          : kept.map(message => withGuardrailNote(message, t, i18n?.language));
      const exportSettings = buildMeta();
      let content = '';

      // Generate content based on selected format
      switch (selectedFormat) {
        case 'txt':
          content = generateTextContent(filteredMessages);
          break;
        case 'markdown':
          content = generateMarkdownContent(filteredMessages);
          break;
        case 'json':
          content = generateJSON(filteredMessages, exportSettings);
          break;
        case 'jsonl':
          content = generateJSONL(filteredMessages, exportSettings);
          break;
        default:
          throw new Error(`Unsupported format: ${selectedFormat}`);
      }

      // Copy to clipboard
      await writeClipboardText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      console.error(`Copy to clipboard failed:`, error);
      setExportError(error.message || 'Copy failed');
    }
  };

  const handleExport = async () => {
    setIsExporting(true);
    setExportError(null);

    try {
      const kept = messages.filter(m => !m.isGreeting);
      // As for Copy: a document carries the mark of a message sent despite a
      // content guardrail under its text; JSON keeps it as data.
      const filteredMessages =
        selectedFormat === 'json' || selectedFormat === 'jsonl'
          ? kept
          : kept.map(message => withGuardrailNote(message, t, i18n?.language));
      const exportSettings = buildMeta();
      const appName = getAppName();

      const options = {
        appId,
        chatId,
        appName,
        isSingleMessage,
        language: currentLanguage,
        verifiedLinks
      };

      // Handle different export formats
      switch (selectedFormat) {
        case 'pdf':
          options.template = pdfConfig.template;
          options.watermark = pdfConfig.watermark;
          await exportChatToFormat(filteredMessages, exportSettings, 'pdf', options);
          break;
        case 'json':
          await exportChatToFormat(filteredMessages, exportSettings, 'json', options);
          break;
        case 'jsonl':
          await exportChatToFormat(filteredMessages, exportSettings, 'jsonl', options);
          break;
        case 'markdown':
          await exportChatToFormat(filteredMessages, exportSettings, 'markdown', options);
          break;
        case 'html':
          await exportChatToFormat(filteredMessages, exportSettings, 'html', options);
          break;
        case 'xlsx':
        case 'csv':
        case 'docx':
        case 'txt':
        case 'pptx': {
          // Loaded on demand so the export libraries (docx, pptxgenjs,
          // write-excel-file) stay out of the initial bundle.
          const exporters = await import('../../../utils/exportFormats');
          const exportFn = {
            xlsx: exporters.exportToXLSX,
            csv: exporters.exportToCSV,
            docx: exporters.exportToDOCX,
            txt: exporters.exportToTXT,
            pptx: exporters.exportToPPTX
          }[selectedFormat];
          await exportFn(filteredMessages, exportSettings, appName, appId, chatId, isSingleMessage);
          break;
        }
        default:
          throw new Error(`Unsupported format: ${selectedFormat}`);
      }

      // Close dialog after successful export
      setTimeout(() => {
        onClose?.();
      }, 500);
    } catch (error) {
      console.error(`Export to ${selectedFormat} failed:`, error);
      setExportError(getExportErrorMessage(error, t) || 'Export failed');
    } finally {
      setIsExporting(false);
    }
  };

  const exportFormats = [
    {
      id: 'pdf',
      name: t('pages.appChat.export.formats.pdf', 'PDF Document'),
      icon: 'file-text',
      description: t('pages.appChat.export.descriptions.pdf', 'Formatted PDF with styling options')
    },
    {
      id: 'docx',
      name: t('pages.appChat.export.formats.docx', 'Word Document'),
      icon: 'document-text',
      description: t('pages.appChat.export.descriptions.docx', 'Microsoft Word document')
    },
    {
      id: 'pptx',
      name: t('pages.appChat.export.formats.pptx', 'PowerPoint'),
      icon: 'presentation-chart-bar',
      description: t(
        'pages.appChat.export.descriptions.pptx',
        'PowerPoint presentation with slides'
      )
    },
    {
      id: 'xlsx',
      name: t('pages.appChat.export.formats.xlsx', 'Excel Spreadsheet'),
      icon: 'table-cells',
      description: t(
        'pages.appChat.export.descriptions.xlsx',
        'Excel workbook with structured data'
      )
    },
    {
      id: 'csv',
      name: t('pages.appChat.export.formats.csv', 'CSV File'),
      icon: 'document-text',
      description: t('pages.appChat.export.descriptions.csv', 'Comma-separated values')
    },
    {
      id: 'txt',
      name: t('pages.appChat.export.formats.txt', 'Text File'),
      icon: 'document-text',
      description: t('pages.appChat.export.descriptions.txt', 'Plain text format')
    },
    {
      id: 'markdown',
      name: t('pages.appChat.export.formats.markdown', 'Markdown'),
      icon: 'code',
      description: t('pages.appChat.export.descriptions.markdown', 'Markdown formatted text')
    },
    {
      id: 'html',
      name: t('pages.appChat.export.formats.html', 'HTML'),
      icon: 'code',
      description: t('pages.appChat.export.descriptions.html', 'HTML document')
    },
    {
      id: 'json',
      name: t('pages.appChat.export.formats.json', 'JSON'),
      icon: 'code',
      description: t('pages.appChat.export.descriptions.json', 'JSON format with metadata')
    },
    {
      id: 'jsonl',
      name: t('pages.appChat.export.formats.jsonl', 'JSON Lines'),
      icon: 'code',
      description: t('pages.appChat.export.descriptions.jsonl', 'JSON Lines format')
    }
  ];

  return (
    <div
      role="presentation"
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-2 sm:p-4"
      onClick={e => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        className="bg-white dark:bg-gray-800 rounded-lg shadow-xl w-full max-w-2xl max-h-[95vh] sm:max-h-[90vh] overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between">
          <h2
            id="export-dialog-title"
            className="text-xl font-semibold text-gray-900 dark:text-gray-100"
          >
            {isSingleMessage
              ? t('pages.appChat.export.dialogTitleSingleMessage', 'Export Message')
              : t('pages.appChat.export.dialogTitle', 'Export Conversation')}
          </h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
            disabled={isExporting}
            aria-label={t('common.close', 'Close')}
          >
            <Icon name="x-mark" size="md" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {/* Format Selection */}
          <div className="mb-6">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
              {t('pages.appChat.export.selectFormat', 'Select export format')}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {exportFormats.map(format => (
                <button
                  key={format.id}
                  onClick={() => setSelectedFormat(format.id)}
                  disabled={isExporting}
                  className={`p-3 sm:p-4 rounded-lg border-2 text-left transition-all ${
                    selectedFormat === format.id
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
                      : 'border-gray-200 dark:border-gray-700 hover:border-gray-300 dark:hover:border-gray-600'
                  } ${isExporting ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  <div className="flex items-start gap-3">
                    <Icon
                      name={format.icon}
                      size="md"
                      className={
                        selectedFormat === format.id
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-gray-500'
                      }
                    />
                    <div className="flex-1 min-w-0">
                      <div
                        className={`font-medium mb-1 ${
                          selectedFormat === format.id
                            ? 'text-blue-900 dark:text-blue-100'
                            : 'text-gray-900 dark:text-gray-100'
                        }`}
                      >
                        {format.name}
                      </div>
                      <div className="text-xs text-gray-500 dark:text-gray-400">
                        {format.description}
                      </div>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* PDF Options */}
          {selectedFormat === 'pdf' && (
            <div className="space-y-4 p-4 bg-gray-50 dark:bg-gray-900/50 rounded-lg">
              <h3 className="text-sm font-medium text-gray-900 dark:text-gray-100">
                {t('pages.appChat.export.pdfOptions', 'PDF Options')}
              </h3>

              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('pages.appChat.export.template', 'Template')}
                </label>
                <select
                  value={pdfConfig.template}
                  onChange={e => setPdfConfig(prev => ({ ...prev, template: e.target.value }))}
                  className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                  disabled={isExporting || Boolean(pinnedTemplate)}
                >
                  {documentTemplates.templates.length > 0 && (
                    <optgroup
                      label={t('pages.appChat.export.companyTemplates', 'Company templates')}
                    >
                      {documentTemplates.templates.map(template => (
                        <option key={template.id} value={template.id}>
                          {template.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <option value="default">
                    {t('pages.appChat.export.templateDefault', 'Default')}
                  </option>
                  <option value="professional">
                    {t('pages.appChat.export.templateProfessional', 'Professional')}
                  </option>
                  <option value="minimal">
                    {t('pages.appChat.export.templateMinimal', 'Minimal')}
                  </option>
                </select>
                {pinnedTemplate && (
                  <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
                    {t(
                      'pages.appChat.export.templatePinned',
                      'This app exports in the "{{name}}" template.',
                      { name: pinnedTemplate.name }
                    )}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('pages.appChat.export.watermarkText', 'Watermark Text')}
                </label>
                <input
                  type="text"
                  value={pdfConfig.watermark.text}
                  onChange={e =>
                    setPdfConfig(prev => ({
                      ...prev,
                      watermark: { ...prev.watermark, text: e.target.value }
                    }))
                  }
                  className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                  placeholder={t(
                    'pages.appChat.export.watermarkPlaceholder',
                    'Enter watermark text'
                  )}
                  disabled={isExporting}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('pages.appChat.export.watermarkPosition', 'Position')}
                </label>
                <select
                  value={pdfConfig.watermark.position}
                  onChange={e =>
                    setPdfConfig(prev => ({
                      ...prev,
                      watermark: { ...prev.watermark, position: e.target.value }
                    }))
                  }
                  className="w-full text-sm border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                  disabled={isExporting}
                >
                  <option value="bottom-right">
                    {t('pages.appChat.export.bottomRight', 'Bottom Right')}
                  </option>
                  <option value="bottom-left">
                    {t('pages.appChat.export.bottomLeft', 'Bottom Left')}
                  </option>
                  <option value="bottom-center">
                    {t('pages.appChat.export.bottomCenter', 'Bottom Center')}
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('pages.appChat.export.watermarkOpacity', 'Opacity')} (
                  {Math.round(pdfConfig.watermark.opacity * 100)}%)
                </label>
                <input
                  type="range"
                  min="0.1"
                  max="1.0"
                  step="0.1"
                  value={pdfConfig.watermark.opacity}
                  onChange={e =>
                    setPdfConfig(prev => ({
                      ...prev,
                      watermark: { ...prev.watermark, opacity: Number.parseFloat(e.target.value) }
                    }))
                  }
                  className="w-full"
                  disabled={isExporting}
                />
              </div>
            </div>
          )}

          {/* Error Message */}
          {exportError && (
            <div className="mt-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
              <div className="flex items-start gap-2">
                <Icon
                  name="exclamation-circle"
                  size="sm"
                  className="text-red-700 dark:text-red-400 mt-0.5"
                />
                <div className="text-sm text-red-800 dark:text-red-200">{exportError}</div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3">
          <button
            onClick={onClose}
            disabled={isExporting}
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            onClick={handleCopy}
            disabled={isExporting || !selectedFormat || !canCopySelectedFormat}
            title={
              !canCopySelectedFormat
                ? t(
                    'pages.appChat.export.copyNotSupported',
                    'Copy not supported for this format. Please use download instead.'
                  )
                : undefined
            }
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {copied ? (
              <>
                <Icon name="check" size="sm" />
                {t('pages.appChat.export.copied', 'Copied!')}
              </>
            ) : (
              <>
                <Icon name="clipboard" size="sm" />
                {t('pages.appChat.export.copy', 'Copy')}
              </>
            )}
          </button>
          <button
            onClick={handleExport}
            disabled={isExporting || !selectedFormat}
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-white bg-action hover:bg-action-hover rounded-lg disabled:bg-gray-400 disabled:cursor-not-allowed flex items-center justify-center gap-2"
          >
            {isExporting ? (
              <>
                <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent"></div>
                {t('pages.appChat.export.exporting', 'Exporting...')}
              </>
            ) : (
              <>
                <Icon name="download" size="sm" />
                {t('pages.appChat.export.export', 'Export')}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ExportDialog;
