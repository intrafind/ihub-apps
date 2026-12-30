// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fieldOf } from './fields.js';

/**
 * Where in the texts beside a GPT a setting may stand that no field holds: in
 * a heading, a label or a table, by the words people use for it. This importer
 * does not take the value from there. It names the file, so nobody is told
 * that nothing is known. A word in the middle of a sentence is no sign: a
 * README speaks of models, canvases and capabilities of many things.
 *
 * @module shared/switchover/readers/customGpt/places
 */

/** Words with no letter or digit beside them, in any language with spaces. */
const words = ({ source }) => new RegExp(`(?<![\\p{L}\\d])(?:${source})(?![\\p{L}\\d])`, 'iu');

/** English, German, French, Spanish, Italian and Portuguese. */
const STARTERS = words(
  /(?:conversation|prompt) starters?|starters?|(?:example|sample|suggested|starter) (?:questions?|prompts?)|beispielfragen|beispielprompts|einstiegsfragen|gesprächs(?:aufhänger|einstiege|starter)|unterhaltungsstarter|amorces|exemples de questions|preguntas (?:de ejemplo|sugeridas)|iniciadores de conversa(?:ción)?|domande (?:di esempio|suggerite)|perguntas (?:sugeridas|de exemplo)|exemplos de perguntas|quebra-gelos?|sugestões de conversa/iu
);
/** A sentence in front of a list of questions: `Ask things like:`. */
const ASKS =
  /(?<![\p{L}\d])(?:ask|try|questions?|prompts?|frag(?:en|e)?|probier\w*|pregunt\w*|demand\w*|chied\w*|pergunt\w*)(?![\p{L}\d])[^:\n]{0,60}[:：][ \t*_]{0,4}$/iu;
const LIST_LINE = /^[ \t]{0,8}(?:[-*+•]|\d{1,3}[.)])[ \t]+\S/;

const A_CAPABILITY = words(
  /web (?:search|browsing)|code interpreter|data analysis|image generation|dall[^\p{L}\d]?e|canvas|websuche|bildgenerierung|datenanalyse|code-interpreter|recherche web|génération d.images|búsqueda web|generación de imágenes|ricerca web|generazione di immagini|pesquisa na web|geração de imagens/iu
);
const CAPABILITIES = words(
  /capabilit(?:y|ies)|fähigkeiten|funktionen|capacités|capacidades|capacità|recursos/iu
);
const SWITCH = words(
  /on|off|enabled?|disabled?|enable|disable|turn|toggle|activated?|tick|yes|no|an|aus|ein|aktivier\p{L}*|deaktivier\p{L}*|einschalten|ausschalten|activ[ea]\p{L}*|désactiv\p{L}*|desactiv\p{L}*|attiv\p{L}*|disattiv\p{L}*|ativ\p{L}*|desativ\p{L}*/iu
);
const TICKED = /[✓✔✅☑☐❌]|\[[ xX]?\]/u;
const SETUP = words(
  /set ?up|configur\p{L}*|settings?|builder|editor|einricht\p{L}*|konfigur\p{L}*|einstellungen|paramètres|ajustes|impostazioni|instalação|configuração/iu
);

const MODEL = words(/models?|modell|modèle|modelo|modello/iu);
const MODEL_WANTED = words(
  /(?:recommended|preferred|default) model|empfohlenes modell|modèle (?:recommandé|par défaut)|modelo (?:recomendado|preferido|padrão)|modello (?:consigliato|predefinito)/iu
);
const MODEL_NAME =
  /(?<![\p{L}\d])(?:chat)?(?:gpt-?[345][\w.-]{0,20}|o[1345](?:-(?:mini|pro))?)(?![\p{L}\d])/iu;

const KNOWLEDGE = words(
  /knowledge(?: (?:files?|base|sources?))?|wissen(?:sdateien|sbasis|squellen)?|connaissances|conocimientos?|conoscenze|conhecimento/iu
);
const ACTIONS = words(
  /(?:gpt |custom )?actions?|(?:openapi )?schema(?: (?:url|address))?|aktionen|acciones|azioni|ações/iu
);
const PRIVACY = words(
  /privacy policy(?: url)?|datenschutz(?:erklärung|hinweise)?|politique de confidentialité|política de privacidade?|informativa sulla privacy/iu
);
const SIGN_IN = words(
  /authentication|authorization|auth(?: (?:type|method))?|custom header(?: name)?|api[ _-]?keys?|oauth|bearer|sign[ -]?in|authentifizierung|anmeldung|api-schlüssel|authentification|autenticaci[oó]n|autenticazione|autenticação/iu
);
/** The same as a label inside a line: `Setup: Auth type: API key`. */
const SIGN_IN_LABEL =
  /(?<![\p{L}\d])(?:authentication|auth (?:type|method)|authentifizierung|anmeldung)(?:\*\*|__)?[:：]/iu;
const SHARING = words(
  /sharing|share|shared|publish|publishing|published|publication(?: steps)?|visibility|freigabe|freigeben|teilen|veröffentlich(?:en|t|ung)|sichtbarkeit|partage|partager|publier|visibilité|compartir|publicar|visibilidade?|condivisione|condividere|pubblica\p{L}*|visibilità|compartilh\p{L}*/iu
);
/** What is shared: words such as "public" and "publish" speak of many other things. */
const IS_THE_GPT = words(/gpts?|links?|store|chatgpt|only me|lien|enlace|collegamento/iu);
const WITH_WHOM = words(
  /only me|anyone|everyone|public|private|team|workspace|organi[sz]ation|invite\p{L}*|nur ich|alle|öffentlich|privat|privé|público|privado|pubblico|privato/iu
);
// Chinese has no spaces between its words.
const CHINESE = {
  starters: /开场白|对话开头|示例问题|建议问题/,
  capabilities: /网页搜索|联网搜索|代码解释器|图像生成|图片生成/,
  model: /推荐模型|模型[:：]/,
  knowledge: /知识库|知识文件/,
  privacy: /隐私政策/,
  signIn: /身份验证|认证|鉴权|授权|密钥/,
  sharing: /公开|私有|私密|分享|共享|发布|仅自己/
};

/** What stands at the front of a line that is a heading, an entry of a list or a row of a table. */
const LABEL =
  /^[ \t]{0,8}(?:(#{1,6})[ \t]+(\S.*)|\|([^|\n]{1,80})\||(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)?(?:\*\*|__)?([^:：*_|\n]{2,60})(?:\*\*|__)?[:：]|\*\*([^*\n]{2,60})\*\*[ \t]*$)/;

/** The lines of a text with their labels and the heading they stand below. */
function linesOf(text) {
  const lines = text.split(/\r?\n/).map(line => line.slice(0, 400));
  let section = '';
  return lines.map((line, at) => {
    const [, sign, heading, cell, label, bold] = LABEL.exec(line) ?? [];
    // The first row of a table names its columns.
    const isHeader = cell !== undefined && /^[ \t]*\|[ \t:|-]+$/.test(lines[at + 1] ?? '');
    const title = heading ?? bold;
    if (sign || bold) section = title;
    return {
      line,
      label: isHeader ? '' : (title ?? cell ?? label ?? '').trim(),
      isHeading: title !== undefined,
      section,
      next: lines.slice(at + 1, at + 8)
    };
  });
}

const isShort = (label, most) => label.split(/\s+/).length <= most;

/** Whether a line is where a setting stands. */
const TELLS = {
  name: ({ label }) => fieldOf(label) === 'name',
  description: ({ label }) => fieldOf(label) === 'description',
  starters: ({ line, label, next }) =>
    (STARTERS.test(label) && isShort(label, 6)) ||
    (ASKS.test(line) && next.slice(0, 2).some(one => LIST_LINE.test(one))),
  capabilities: ({ line, label, section, isHeading, next }) =>
    (A_CAPABILITY.test(line) && (SWITCH.test(line) || TICKED.test(line) || SETUP.test(section))) ||
    (isHeading &&
      CAPABILITIES.test(label) &&
      isShort(label, 6) &&
      next.some(one => A_CAPABILITY.test(one))),
  model: ({ line, label, next }) =>
    fieldOf(label) === 'model' ||
    MODEL_WANTED.test(label) ||
    (MODEL.test(line) && MODEL_NAME.test(line)) ||
    (MODEL.test(label) && isShort(label, 6) && next.slice(0, 4).some(one => MODEL_NAME.test(one))),
  knowledge: ({ label }) => KNOWLEDGE.test(label) && isShort(label, 4),
  actions: ({ label }) => ACTIONS.test(label) && isShort(label, 4),
  privacy: ({ label }) => PRIVACY.test(label) && isShort(label, 6),
  signIn: ({ line, label }) =>
    (SIGN_IN.test(label) && isShort(label, 6)) || SIGN_IN_LABEL.test(line),
  sharing: ({ line, label, next }) =>
    (SHARING.test(line) && IS_THE_GPT.test(line)) ||
    (SHARING.test(label) &&
      isShort(label, 4) &&
      [line, ...next.slice(0, 4)].some(one => IS_THE_GPT.test(one) || WITH_WHOM.test(one)))
};

/**
 * The settings a text about a GPT tells of.
 *
 * @returns {string[]}
 */
export function settingsIn(text) {
  const lines = linesOf(text);
  return Object.keys(TELLS).filter(
    field =>
      lines.some(TELLS[field]) || lines.some(({ line }) => CHINESE[field]?.test(line) ?? false)
  );
}

/** The settings among them that have a heading of their own. */
export function settingsInHeadings(text) {
  const headings = linesOf(text).filter(({ isHeading }) => isHeading);
  return Object.keys(TELLS).filter(field => headings.some(TELLS[field]));
}

/** The first sentence of a README below its title: often the description of what it is about. */
export function hasOpening(text) {
  const [title, first = ''] = text.split(/\r?\n/).filter(line => line.trim());
  return /^#[ \t]/.test(title ?? '') && /^[\p{L}\d*_"“„][^\n]{19,400}$/u.test(first.trim());
}

/** Whether a document is a text to put at the start or the end of the instructions. */
export const isAddition = text =>
  /(?<![\p{L}\d])(?:add|append|paste|insert|put|copy)(?![\p{L}\d])[^\n]{0,120}(?<![\p{L}\d])(?:bottom|end|top|beginning|start)(?![\p{L}\d]) of[^\n]{0,60}(?<![\p{L}\d])(?:instructions?|system prompt|prompt)(?![\p{L}\d])/iu.test(
    text
  ) ||
  /(?<![\p{L}\d])am (?:ende|anfang)[^\n]{0,60}(?:anweisungen|instruktionen|systemprompt)[^\n]{0,60}(?:einfügen|ergänzen|anhängen|kopieren)/iu.test(
    text
  );
