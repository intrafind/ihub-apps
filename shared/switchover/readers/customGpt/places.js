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
  /web (?:search|browsing)|code interpreter|data analysis|image generation|dall[^\p{L}\d]?e|websuche|bildgenerierung|datenanalyse|code-interpreter|recherche web|génération d.images|búsqueda web|generación de imágenes|ricerca web|generazione di immagini|pesquisa na web|geração de imagens/iu
);
/** Also a product and a page to draw on, so it counts only under a heading of its kind. */
const CANVAS = words(/canvas/iu);
const CAPABILITIES = words(
  /capabilit(?:y|ies)|fähigkeiten|funktionen|capacités|capacidades|capacità|recursos/iu
);
const SWITCH = words(
  /enabled?|disabled?|enable|disable|turn(?:ed)? o(?:n|ff)|toggle|activated?|aktivier\p{L}*|deaktivier\p{L}*|einschalten|ausschalten|activ[ea]\p{L}*|désactiv\p{L}*|desactiv\p{L}*|attiv\p{L}*|disattiv\p{L}*|ativ\p{L}*|desativ\p{L}*/iu
);
/** `Web search: on`, `| Web search | yes |`. In a sentence these words say nothing. */
const SWITCHED = /[:=|(–—-][ \t*_]{0,6}(?:on|off|yes|no|true|false|an|aus|ja|nein)(?![\p{L}\d])/iu;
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
/** `Set the authentication to API key`: what is chosen and one of the choices, on a short line. */
const SIGN_IN_FIELD = words(
  /authentication|authentifizierung|anmeldung|authentification|autenticaci[oó]n|autenticazione|autentica[cç][aã]o/iu
);
const SIGN_IN_CHOICE = words(
  /api[ _-]?keys?|oauth|bearer|basic|none|keine|api-schlüssel|aucune|ninguna|nessuna|nenhuma|chave/iu
);
const SHARING = words(
  /sharing|share|publish|publishing|publication(?: steps)?|visibility|freigabe|freigeben|teilen|veröffentlich(?:en|ung)|sichtbarkeit|partage|partager|publier|visibilité|compartir|publicar|visibilidade?|condivisione|condividere|visibilità|compartilh\p{L}*/iu
);
const GPT = String.raw`(?:custom |chat)?gpts?`;
const SHARES = String.raw`shar(?:e|ed|ing)|publish(?:ed|ing)?|publicly|public|private|visib\p{L}+|teil(?:e|en|t)|geteilt|veröffentlich\p{L}*|öffentlich|privat|freigeben|freigegeben|partag\p{L}+|publi\p{L}+|compart\p{L}+|condivi\p{L}+|pubblic\p{L}+`;
/**
 * That the GPT is what people share: both words with a few others between them,
 * the store, or the choices of ChatGPT. People share keys, databases and posts too.
 */
const SHARES_THE_GPT = [
  new RegExp(
    `(?<![\\p{L}\\d])(?:${SHARES})[ \\t]+(?:[^\\s.!?;]+[ \\t]+){0,4}${GPT}(?![\\p{L}\\d])`,
    'iu'
  ),
  new RegExp(
    `(?<![\\p{L}\\d])${GPT}[ \\t]+(?:[^\\s.!?;]+[ \\t]+){0,4}(?:${SHARES})(?![\\p{L}\\d])`,
    'iu'
  ),
  words(/gpt store/iu),
  words(
    /(?:anyone|everyone|people|users|jeder|alle) (?:with|mit) (?:the|a|dem|einem) link|only me|nur ich/iu
  )
];
const SHARES_ELSE = words(
  /(?:api |access )?(?:keys?|tokens?)|secrets?|passwords?|databases?|datenbank(?:en)?|schlüssel|passw[oö]rte?r?/iu
);
/** `Sharing: public`, or the first words below such a heading. */
const WITH_WHOM =
  /^[ \t>*_+-]{0,8}(?:only me|anyone|everyone|public|private|team|workspace|(?:my |our )?organi[sz]ation|invite[- ]only|link|gpt store|nur ich|alle|öffentlich|privat|privé|público|privado|pubblico|privato)(?![\p{L}\d])/iu;
// Chinese has no spaces between its words.
const CHINESE = {
  starters: /开场白|对话开头|示例问题|建议问题/,
  capabilities: /网页搜索|联网搜索|代码解释器|图像生成|图片生成/,
  model: /推荐模型|模型[:：]/,
  knowledge: /知识库|知识文件/,
  privacy: /隐私政策/,
  signIn: /身份验证|认证|鉴权|授权|密钥/,
  sharing: /仅自己|(?:分享|共享|发布|公开).{0,8}GPT|GPT.{0,8}(?:分享|共享|发布|公开|私有|私密)/i
};

/** A heading for it. */
const CHINESE_SHARING = /^[^\p{L}]{0,6}(?:公开|分享|共享|发布|可见性).{0,4}$/u;

/** What stands at the front of a line that is a heading, an entry of a list or a row of a table. */
const LABEL =
  /^[ \t]{0,8}(?:(#{1,6})[ \t]+(\S.*)|\|([^|\n]{1,80})\||(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)?(?:\*\*|__)?([^:：*_|\n]{2,60})(?:\*\*|__)?[:：]|\*\*([^*\n]{2,60})\*\*[ \t]*$)/;

/** The lines of a text. Some editors save `#` and `*` as `\\#` and `\\*`. */
const plainLines = text =>
  text
    .normalize('NFC')
    .split(/\r?\n/)
    .map(line => line.slice(0, 400).replace(/\\([#*_|`>-])/g, '$1'));

/** The lines of a text with their labels and the heading they stand below. */
function linesOf(text) {
  const lines = plainLines(text);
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

const ADDRESS = /https?:\/\/\S/i;
const IMPORT_URL =
  /(?<![\p{L}\d])import (?:it |schema )?(?:from|via|by) (?:an? )?url(?![\p{L}\d])/iu;
/** `the GPT knowledge`, `the knowledge of the GPT` */
const KNOWLEDGE_OF_GPT =
  /(?<![\p{L}\d])(?:gpts?(?:['’]s)?[ \t]+knowledge|knowledge[ \t]+(?:base |files? )?(?:of|for)[ \t]+(?:the |this |your )?(?:custom )?gpt)(?![\p{L}\d])/iu;
/** The first line with a text in it. */
const firstOf = lines => lines.find(line => line.trim()) ?? '';
const isShort = (label, most) => label.split(/\s+/).length <= most;

/** Whether a line is where a setting stands. */
const TELLS = {
  name: ({ label }) => fieldOf(label) === 'name',
  description: ({ label }) => fieldOf(label) === 'description',
  starters: ({ line, label, next }) =>
    (STARTERS.test(label) && isShort(label, 6)) ||
    (ASKS.test(line) && next.slice(0, 2).some(one => LIST_LINE.test(one))),
  capabilities: ({ line, label, section, next }) =>
    (A_CAPABILITY.test(line) &&
      (SWITCH.test(line) || SWITCHED.test(line) || TICKED.test(line) || SETUP.test(section))) ||
    (CAPABILITIES.test(label) &&
      isShort(label, 6) &&
      [line, ...next].some(one => A_CAPABILITY.test(one) || CANVAS.test(one))),
  model: ({ line, label, next }) =>
    fieldOf(label) === 'model' ||
    MODEL_WANTED.test(label) ||
    (MODEL.test(line) && MODEL_NAME.test(line)) ||
    (MODEL.test(label) && isShort(label, 6) && next.slice(0, 4).some(one => MODEL_NAME.test(one))),
  knowledge: ({ line, label }) =>
    (KNOWLEDGE.test(label) && isShort(label, 4)) || KNOWLEDGE_OF_GPT.test(line),
  actions: ({ line, label, next }) =>
    (ACTIONS.test(label) && isShort(label, 4)) ||
    (IMPORT_URL.test(line) && [line, ...next.slice(0, 3)].some(one => ADDRESS.test(one))),
  privacy: ({ line, label, next }) =>
    (PRIVACY.test(label) && isShort(label, 6)) ||
    (PRIVACY.test(line) && [line, next[0] ?? ''].some(one => ADDRESS.test(one))),
  signIn: ({ line, label }) =>
    (SIGN_IN.test(label) && isShort(label, 6)) ||
    SIGN_IN_LABEL.test(line) ||
    (SIGN_IN_FIELD.test(line) && SIGN_IN_CHOICE.test(line) && isShort(line.trim(), 14)),
  sharing: ({ line, label, next }) =>
    line
      .split(/[.!?;][ \t]/)
      .some(one => SHARES_THE_GPT.some(way => way.test(one)) && !SHARES_ELSE.test(one)) ||
    CHINESE_SHARING.test(label) ||
    (SHARING.test(label) &&
      isShort(label, 4) &&
      [
        line.slice(line.indexOf(label) + label.length).replace(/^[*_:：|\s]+/, ''),
        firstOf(next)
      ].some(one => WITH_WHOM.test(one)))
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

/** What a README can be about in place of one GPT. */
const OTHER_THING =
  /(?<![\p{L}\d])(?:servers?|mcp|skills?|collections?|librar(?:y|ies)|repositor(?:y|ies)|repo|awesome|plugins?|packages?|sdks?|cli|templates?|(?:custom )?gpts|list of|prompts|sammlung|bibliothek|vorlagen|colección|coleção|raccolta)(?![\p{L}\d])/iu;
const ONE_GPT = /(?<![\p{L}\d])(?:custom |chat)?gpt(?![\p{L}\d])/iu;

const TITLE = /^#[ \t]+(\S.*)$/;
/** No sentence: a badge, a link, a quotation, a rule, bold words alone, `Status: draft`. */
const NO_SENTENCE =
  /^(?:[^\p{L}\d]*$|[[!<|]|https?:|(?:\*\*|__)[^*]*(?:\*\*|__)[ \t]*$|[^\p{L}\d]{0,6}[^:：.!?]{1,40}[:：])/u;
/** How a description of a GPT starts: with an article, or with what it does. */
const DESCRIBES =
  /^(?:(?:an?|this|your|ein|eine|dieser|dieses|un|une|ce|cet|este|esta|uma?|questo|questa)[ \t]|(?:help|plan|creat|writ|generat|turn|analy[sz]|answer|find|get|build|mak|explain|transform|convert|guid|assist|provid|summari[sz]|review|translat|design|draft|teach|learn|track|search|draw|manag|recommend|suggest)(?:e?s|e)?[ \t]|(?:hilft|erstellt|schreibt|plant|beantwortet|aide|crée|ayuda|crea|ajuda|cria|aiuta)[ \t])/iu;

/** The title of a README and its first sentence, or `''` for each. */
function startOf(text) {
  const lines = plainLines(text).map(line => line.trim());
  const at = lines.findIndex(line => TITLE.test(line));
  const title = at < 0 ? '' : TITLE.exec(lines[at])[1].trim();
  const below = lines.slice(at + 1, at + 30);
  const end = below.findIndex(line => /^#{1,6}[ \t]/.test(line));
  const first = below
    .slice(0, end < 0 ? undefined : end)
    .find(line => line && !NO_SENTENCE.test(line));
  return { title, sentence: (first ?? '').split(/(?<=[.!?])[ \t]/)[0] };
}

/**
 * The title of a README when it can be the name of the GPT: not that of a
 * server or a collection. `''` otherwise.
 */
export function titleOf(text) {
  const { title, sentence } = startOf(text);
  const isOther = [title, sentence].some(one => OTHER_THING.test(one) && !ONE_GPT.test(one));
  return isOther ? '' : title;
}

/** Whether a README starts with a sentence that says what the GPT does. */
export function hasOpening(text, name) {
  const { title, sentence } = startOf(text);
  if (sentence.length < 20 || sentence.length > 400 || /\?$/.test(sentence)) return false;
  if (!titleOf(text) && title) return false;
  if (OTHER_THING.test(sentence) && !ONE_GPT.test(sentence)) return false;
  const isNamed = [name, title].some(
    one => one.length > 2 && sentence.toLowerCase().includes(one.toLowerCase())
  );
  return isNamed || DESCRIBES.test(sentence);
}

/** Whether a text names a file among the knowledge files: below a heading, a label or a sentence for them. */
export function listsAsKnowledge(text, isNamed) {
  let intro = '';
  return linesOf(text).some(({ line, label, section }) => {
    if (/[:：][ \t*_]*$/.test(line)) intro = line;
    else if (line.trim() && !LIST_LINE.test(line)) intro = '';
    const about = [isShort(section, 6) ? section : '', isShort(label, 6) ? label : '', intro];
    const isRow = /^[ \t]*\|/.test(line) && KNOWLEDGE.test(line);
    return (
      isNamed(line) &&
      (isRow || about.some(one => KNOWLEDGE.test(one))) &&
      !/(?<![\p{L}\d])(?:not|never|don['’]t|nicht|kein\p{L}*)(?![\p{L}\d])/iu.test(
        `${intro} ${line}`
      )
    );
  });
}

/** Whether a document is a text to put at the start or the end of the instructions. */
export const isAddition = text =>
  /(?<![\p{L}\d])(?:add|append|paste|insert|put|copy)(?![\p{L}\d])[^\n]{0,120}(?<![\p{L}\d])(?:bottom|end|top|beginning|start)(?![\p{L}\d]) of[^\n]{0,60}(?<![\p{L}\d])(?:instructions?|system prompt|prompt)(?![\p{L}\d])/iu.test(
    text
  ) ||
  /(?<![\p{L}\d])am (?:ende|anfang)[^\n]{0,60}(?:anweisungen|instruktionen|systemprompt)[^\n]{0,60}(?:einfügen|ergänzen|anhängen|kopieren)/iu.test(
    text
  );
