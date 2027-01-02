// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The language a person writes in, told from the small words of a message.
 *
 * Small local models lose it: with a European name, a € amount or a file in
 * another language in view, they answer an English question in German, or a
 * German one in English. A general rule ("answer in the language of the
 * user") does not help them, the name of the language does. So this only has
 * to be right when it says something: an unclear message gives null, and the
 * model then decides as before.
 */

const WORDS = {
  English:
    'the and is are not i a my at do for with of to from which what how has have you your this that please can summarize summarise translate explain write',
  German:
    'der die das und ist sind nicht für mit von den dem ein eine einen wie was welche ich wir bitte kann zusammen fasse übersetze erkläre schreibe auf im zu',
  French:
    'le les des est et une pour avec dans qui que quel quelle sont pas vous nous je du au résume traduis explique',
  Spanish:
    'el los las es y una para con por qué cómo cuál son del al yo está resume traduce explica quiero',
  Italian:
    'il gli è e una per con che come quale sono non della nel di riassumi traduci spiega vorrei',
  Dutch: 'het een en is van voor met niet zijn wat hoe welke ik wij op vertaal leg samen',
  Polish: 'jest i w na z nie się do jak jaki jaka które proszę są dla przetłumacz streść',
  Portuguese: 'o os as é e uma para com não que como qual são do da em resuma traduza explique'
};
const LANGUAGES = Object.entries(WORDS).map(([name, words]) => [name, new Set(words.split(' '))]);

/** How much of a long message is read. */
const MAX_CHARS = 4000;

function languageOfPassage(text) {
  const words = text.toLowerCase().match(/\p{L}+/gu) || [];
  const [best, second] = LANGUAGES.map(([name, known]) => ({
    name,
    hits: words.filter(word => known.has(word)).length
  })).sort((a, b) => b.hits - a.hits);
  return best.hits >= 2 && best.hits >= 2 * second.hits ? best.name : null;
}

/**
 * The language of a message, as its English name, or null when it is not clear.
 *
 * A request and the text it is about can have two languages ("Fasse zusammen:"
 * above an English mail). So the first line has to agree with the whole, and
 * the last one must not disagree.
 *
 * @param {string} text - what the person typed, without files and templates
 * @returns {string|null}
 */
export function languageOfMessage(text) {
  const lines = String(text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  if (!lines.length) return null;
  const language = languageOfPassage(lines.join('\n').slice(0, MAX_CHARS));
  if (!language || lines.length === 1) return language;
  if (languageOfPassage(lines[0].slice(0, MAX_CHARS)) !== language) return null;
  const last = languageOfPassage(lines.at(-1).slice(-MAX_CHARS));
  return last === null || last === language ? language : null;
}

/** Whether the app puts words of its own around what the person typed. */
function hasOwnTemplate({ promptTemplate }) {
  if (!promptTemplate) return false;
  const texts =
    typeof promptTemplate === 'object' ? Object.values(promptTemplate) : [promptTemplate];
  return texts.some(text =>
    String(text || '')
      .replaceAll('{{content}}', '')
      .trim()
  );
}

/**
 * The line for the system prompt that names the language of the user, or ''.
 * A message without a clear language ("ok, go on") keeps that of the one before.
 * None for an app with a prompt template: there the message may be the text to
 * work on, as in a translator, and the template says what comes out.
 *
 * @param {Object[]} messages - the chat as the client sent it
 * @returns {string}
 */
export function answerLanguageLine(messages) {
  const typed = (messages || []).filter(
    message => message?.role === 'user' && typeof message.content === 'string'
  );
  const newest = typed.at(-1);
  if (newest && hasOwnTemplate(newest)) return '';
  // A long text with no clear language is material in two languages, not a short reply.
  const candidates =
    newest && newest.content.trim().length > 80 ? [newest] : typed.slice(-5).reverse();
  for (const message of candidates) {
    const language = languageOfMessage(message.content);
    if (language) {
      return `The user writes in ${language}. Write your answer in ${language}, unless the user or the instructions above ask for another language, for example for a translation.`;
    }
  }
  return '';
}
