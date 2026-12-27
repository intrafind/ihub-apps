// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { cleanHex, NAMED_COLOURS, styleOf, toneStyles } from '../../../../shared/slideTones.js';
import configCache from '../../../configCache.js';
import { isFeatureEnabled } from '../../../featureRegistry.js';
import logger from '../../../utils/logger.js';
import { optionalString, toolFailure } from '../documentToolHelpers.js';
import { embedSource, toolArgsOf } from '../editableSource.js';
import { holdGeneratedFile } from '../generatedFiles.js';
import { assertWellFormed, openPackage } from '../ooxml/opcPackage.js';
import { buildBaseTemplate } from '../pptx/baseTemplate.js';
import { loadPresentationTemplate } from '../pptx/pptxTemplate.js';
import { drawnSlideArea } from '../pptx/restylePptx.js';
import { renderInWorker } from '../renderService.js';
import { applyTemplateToPptxSpec, templateBundleFor } from '../templates/applyTemplate.js';
import { CREATE_PPTX_SCRIPT_TOOL } from './pptxScriptToolDefinitions.js';
import { scriptDeckWarnings } from './scriptChecks.js';
import { runSlideScript } from './scriptRunner.js';

/**
 * `create_pptx_script`: the model writes a PptxGenJS script, the server runs
 * it in a child process of its own (`scriptRunner.js`) and hands the deck to
 * the chat. The free alternative to `create_pptx`, whose slides are filled
 * from a spec: here the model places every shape itself.
 *
 * The tool runs only while the `pptxScripts` feature (Preview) is on.
 */

export const PPTX_SCRIPTS_FEATURE = 'pptxScripts';
const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const EMU_PER_INCH = 914400;

/**
 * What the script gets as `brand`: the colours, fonts and tones of a
 * template, and the slide size in inches.
 *
 * @param {Buffer} template - The PowerPoint template.
 * @returns {Promise<{ brand: Object, size: Object }>}
 */
export async function scriptBrand(template) {
  const loaded = await loadPresentationTemplate(template);
  const theme = loaded.masters[0]?.theme || { colors: {}, fonts: {} };
  const colors = {};
  for (const [role, value] of Object.entries(theme.colors || {})) {
    const hex = cleanHex(value);
    if (hex) colors[role] = hex;
  }
  const styles = toneStyles(theme.colors || {});
  const tone = ({ fill, text, label, rule }) => ({ fill, text, label, rule });
  // Every name works: one the theme has no colour for takes the closest it has.
  const hues = {};
  for (const name of Object.keys(styles.hues).length ? NAMED_COLOURS : []) {
    hues[name] = { ...tone(styleOf(styles, name)), solid: tone(styleOf(styles, `${name}-solid`)) };
  }
  const size = {
    width: Number((loaded.slideSize.cx / EMU_PER_INCH).toFixed(3)),
    height: Number((loaded.slideSize.cy / EMU_PER_INCH).toFixed(3))
  };
  const inches = emu => Number((emu / EMU_PER_INCH).toFixed(3));
  const drawn = drawnSlideArea(loaded);
  return {
    brand: {
      colors,
      fonts: {
        heading: theme.fonts?.major || theme.fonts?.minor || 'Calibri',
        body: theme.fonts?.minor || theme.fonts?.major || 'Calibri'
      },
      tones: {
        light: tone(styles.light),
        dark: tone(styles.dark),
        accent: tone(styles.accent)
      },
      // The colour that stands out: accent1 of a template can be a grey.
      highlight: styles.rule,
      highlightHue: Object.keys(styles.names).find(
        name => styles.hues[styles.names[name]].rule === styles.rule
      ),
      hues,
      // The colour names this template has a colour of its own for.
      hueNames: Object.keys(styles.names),
      muted: styles.muted,
      slide: size,
      // With onTemplate, each slide is scaled into this area of the template (title included).
      area: { x: inches(drawn.x), y: inches(drawn.y), w: inches(drawn.cx), h: inches(drawn.cy) }
    },
    size
  };
}

/**
 * The brand of the template the deck would use, with the template itself.
 *
 * @param {Object} [app]
 * @param {string} [requested] - Template id the model asked for.
 * @returns {Promise<{ brand: Object, size: Object, templateId: string|null, template: Buffer, spec: Object }>}
 */
export async function scriptBrandFor(app, requested) {
  const bundle = await templateBundleFor({ format: 'pptx', app, requested });
  const applied = applyTemplateToPptxSpec({ slides: [], brand: {} }, bundle);
  const template = applied.assets?.powerpointTemplate
    ? Buffer.from(applied.assets.powerpointTemplate)
    : await buildBaseTemplate(applied.spec.brand);
  return {
    ...(await scriptBrand(template)),
    templateId: applied.templateId,
    template,
    spec: applied.spec
  };
}

/** Whether the `pptxScripts` feature is on. */
export function pptxScriptsEnabled(features = configCache.getFeatures?.() || {}) {
  return isFeatureEnabled(PPTX_SCRIPTS_FEATURE, features);
}

/**
 * @param {Object} params - Tool arguments plus the trusted context (`user`,
 *   `chatId`, `appConfig`).
 * @returns {Promise<Object>}
 */
export async function runCreatePptxScript(params) {
  try {
    if (!pptxScriptsEnabled()) {
      return {
        success: false,
        error:
          'Presentations from scripts are switched off on this server. Use create_pptx instead.'
      };
    }
    const title = optionalString(params.title, 300) || 'Presentation';
    const context = await scriptBrandFor(params.appConfig, params.template);
    const started = Date.now();
    const result = await runSlideScript({
      script: params.script,
      brand: context.brand,
      size: context.size,
      onTemplate: params.onTemplate === true
    });
    let buffer = result.buffer;
    // The output is the model's: check it is a package PowerPoint opens before it reaches the user.
    const pkg = await openPackage(buffer);
    await assertWellFormed(pkg);
    const warnings = [...result.warnings, ...(await scriptDeckWarnings(buffer))];
    if (params.onTemplate === true) {
      const restyled = await renderInWorker('pptxRestyle', {
        spec: {
          brand: context.spec.brand,
          footer: context.spec.footer,
          slideNumbers: context.spec.slideNumbers !== false,
          title,
          author: context.spec.author
        },
        assets: { deck: buffer, powerpointTemplate: context.template }
      });
      buffer = restyled.buffer;
      warnings.push(...restyled.warnings);
    }
    logger.info('Presentation generated from a script', {
      component: 'PptxScriptService',
      slides: result.slides,
      bytes: buffer.length,
      template: context.templateId,
      onTemplate: params.onTemplate === true,
      durationMs: Date.now() - started
    });
    const file = holdGeneratedFile({
      user: params.user,
      chatId: params.chatId,
      data: await embedSource(buffer, 'pptx', {
        tool: CREATE_PPTX_SCRIPT_TOOL.id,
        args: toolArgsOf(params, CREATE_PPTX_SCRIPT_TOOL)
      }),
      mimeType: PPTX_MIME,
      name: params.filename || title,
      meta: { slides: result.slides }
    });
    return {
      success: true,
      file,
      files: [file],
      ...(context.templateId ? { template: context.templateId } : {}),
      ...(warnings.length ? { warnings } : {}),
      ...(result.log.length ? { log: result.log } : {}),
      message: `Created the presentation "${file.name}" (${result.slides} slide${result.slides === 1 ? '' : 's'}) from the script. ${warnings.length ? 'Fix the warnings and call the tool again with the corrected script under the same filename. ' : ''}The user sees a download card for it in the chat — do not add a link.`
    };
  } catch (error) {
    // A failed script's console output comes back in `details.log`.
    return toolFailure(error, 'The presentation could not be created from the script.');
  }
}
