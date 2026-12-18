// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V282 — the AI-use notice says what iFinder's says
 *
 * The default text of the AI-use acknowledgement (`platform.aiAcknowledgement.text`)
 * becomes the wording of iFinder's AI notice, in English and German. A language
 * whose text is still the one V242 wrote gets the new text; a text an admin
 * changed is kept. The version (`requiredVersion`) stays: editing the text never
 * asks users again, so existing confirmations stay valid.
 */

export const version = '282';
export const description = 'ai_acknowledgement_ifinder_text';

/** The text V242 wrote. */
export const PREVIOUS_TEXT = Object.freeze({
  en: "This platform uses AI systems. Their answers can be incorrect or incomplete. Please use them responsibly and follow your organisation's AI policy.",
  de: 'Diese Plattform nutzt KI-Systeme. Deren Antworten können falsch oder unvollständig sein. Bitte nutzen Sie sie verantwortungsvoll und beachten Sie die KI-Richtlinie Ihrer Organisation.'
});

/** iFinder's AI notice as plain text, one paragraph per point. */
export const TEXT = Object.freeze({
  en: [
    'Some features work with artificial intelligence (AI). This means the answers are created by a computer, not a person.',
    'AI can make mistakes. Check the results.',
    'Make your own decisions. Do not make decisions about people based on AI alone.',
    'Sharing text written by the AI? Then say that it comes from an AI.',
    'Only enter data that you are allowed to use for your work.'
  ].join('\n\n'),
  de: [
    'Einige Funktionen arbeiten mit künstlicher Intelligenz (KI). Das bedeutet: Die Antworten erstellt ein Computer, nicht ein Mensch.',
    'KI kann Fehler machen. Prüfen Sie die Ergebnisse.',
    'Entscheiden Sie selbst. Treffen Sie keine Entscheidungen über Menschen allein auf Grundlage von KI.',
    'Sie teilen einen Text, den die KI geschrieben hat? Dann geben Sie an, dass er von einer KI stammt.',
    'Geben Sie nur Daten ein, die Sie für Ihre Arbeit verwenden dürfen.'
  ].join('\n\n')
});

export async function precondition(ctx) {
  return await ctx.fileExists('config/platform.json');
}

export async function up(ctx) {
  const platform = await ctx.readJson('config/platform.json');
  const text = platform?.aiAcknowledgement?.text;
  if (!text || typeof text !== 'object' || Array.isArray(text)) {
    ctx.log('No platform.aiAcknowledgement.text — the built-in text applies');
    return;
  }
  const updated = Object.keys(TEXT).filter(code => text[code] === PREVIOUS_TEXT[code]);
  if (updated.length === 0) {
    ctx.log('The AI-use notice text was changed by an admin — left as it is');
    return;
  }
  for (const code of updated) text[code] = TEXT[code];
  await ctx.writeJson('config/platform.json', platform);
  ctx.log(`AI-use notice text aligned with iFinder (${updated.join(', ')})`);
}
