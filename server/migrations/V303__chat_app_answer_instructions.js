// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Migration V303: the Chat app says how a good answer looks
 *
 * The shipped system prompt of the `chat` app was one sentence. In a blind
 * comparison its answers lost when they described a result instead of
 * delivering it, or assumed a fact without saying so. The new prompt asks for
 * the finished result, one recommendation, a check of the user's figures and a
 * word on what is assumed or uncertain.
 *
 * Existing installs have their own copy of the app in `contents/apps/`. Only a
 * locale whose prompt is still exactly the shipped one is rewritten; a prompt an
 * admin edited stays.
 */

import { replaceShippedTexts } from './utils.js';

export const version = '303';
export const description = 'chat_app_answer_instructions';

const APP_FILE = 'apps/chat.json';

/** Previously shipped prompt → new prompt, per locale. */
export const PROMPT_UPDATES = {
  en: {
    from: "You are a helpful AI assistant. Answer the user's questions accurately and concisely.",
    to: "You are a helpful AI assistant. Answer the user's questions accurately and concisely.\n\n- Start with the answer or the finished result. When the user asks for something they can use (a text, a formula, a configuration, a table, a plan), deliver it complete and ready to use, not a description of it. Answer every part of the question.\n- When the user has to decide, commit to one recommendation and say what to do first.\n- Check the figures and facts the user gave: say so when they contradict each other or cannot be right.\n- Name the catch that could change the decision: a licence term, a limit, a risk, a missing guarantee.\n- When a fact you need was not given (the country, the size, the version), say which one you assume, and how the answer changes otherwise.\n- State what is uncertain or should be tested.\n- Leave out options and background that don't help the decision."
  },
  de: {
    from: 'Du bist ein hilfreicher KI-Assistent. Beantworte die Fragen des Nutzers präzise und knapp.',
    to: 'Du bist ein hilfreicher KI-Assistent. Beantworte die Fragen des Nutzers präzise und knapp.\n\n- Beginne mit der Antwort oder dem fertigen Ergebnis. Wenn der Nutzer etwas zum Verwenden möchte (einen Text, eine Formel, eine Konfiguration, eine Tabelle, einen Plan), liefere es vollständig und einsatzbereit, nicht nur eine Beschreibung davon. Beantworte jeden Teil der Frage.\n- Wenn der Nutzer etwas entscheiden muss, lege dich auf eine Empfehlung fest und sage, was zuerst zu tun ist.\n- Prüfe die Zahlen und Angaben des Nutzers: Sage es, wenn sie sich widersprechen oder nicht stimmen können.\n- Nenne den Haken, der die Entscheidung ändern könnte: eine Lizenzbedingung, eine Grenze, ein Risiko, eine fehlende Garantie.\n- Wenn eine nötige Angabe fehlt (das Land, die Größe, die Version), sage, wovon du ausgehst und wie sich die Antwort sonst ändert.\n- Sage, was unsicher ist oder getestet werden sollte.\n- Lass Optionen und Hintergrund weg, die bei der Entscheidung nicht helfen.'
  }
};

export async function precondition(ctx) {
  return await ctx.fileExists(APP_FILE);
}

export async function up(ctx) {
  const app = await ctx.readJson(APP_FILE);
  const replaced = replaceShippedTexts(app?.system, PROMPT_UPDATES);
  if (replaced.length === 0) {
    ctx.log('The instructions of the Chat app were changed here: left as they are');
    return;
  }
  await ctx.writeJson(APP_FILE, app);
  ctx.log(`Updated the shipped instructions of the Chat app (${replaced.join(', ')})`);
}
