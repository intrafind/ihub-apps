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
  /privacy policy(?: url)?|datenschutz(?:erklärung|hinweise)?|politique de confidentialité|política de privacidade?|informativa sulla privacy|personvern(?:adresse|erklæring)?/iu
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
/** `Em "Autenticação", … API Key`: the label as the editor shows it, inside a sentence. */
const SIGN_IN_QUOTED =
  /(?:["“”„«‘’'`]|\*\*|__)(?:authentication(?: type)?|authentifizierung|anmeldung|authentification|autenticaci[oó]n|autenticazione|autentica[cç][aã]o)(?:["“”»‘’'`]|\*\*|__)/iu;
const SHARING = words(
  /sharing|share|publish|publishing|publication(?: steps)?|visibility|freigabe|freigeben|teilen|veröffentlich(?:en|ung)|sichtbarkeit|partage|partager|publier|visibilité|compartir|publicar|visibilidade?|condivisione|condividere|visibilità|compartilh\p{L}*/iu
);
const SHARE_WORDS = String.raw`shar(?:e|ed|ing)|publish(?:ed|ing)?|public|private|visible|visibility|teilen?|geteilt|veröffentlich\p{L}*|öffentliche?[sn]?|private[sn]?|privat|freigeben|freigegeben|partag\p{L}+|publi\p{L}+|privé|compart\p{L}+|privado|condivi\p{L}+|pubblic\p{L}+|privato`;
/** Words that can stand between them. After any other, something else is shared. */
const BETWEEN = String.raw`the|this|that|your|my|our|a|an|own|new|finished|sie|custom|link|links|to|access|of|is|are|was|be|can|must|should|stays?|only|not|then|now|as|it|das|dieses|ihr|dein|eigenes|fertige|den|link|zum|ist|bleibt|kann|wird|nur|nicht|für|alle|mit|dem|team|le|ce|votre|o|seu|este|el|tu|il|tuo|è|é|es|est`;
/**
 * That the GPT is what people share: both words with only small words between
 * them, the store, or the choices of ChatGPT. People share keys, databases and
 * posts too, and with a GPT.
 */
const SHARES_THE_GPT = [
  new RegExp(
    `(?<![\\p{L}\\d])(?:${SHARE_WORDS})[ \\t]+(?:(?:${BETWEEN})[ \\t]+){0,5}\\(?(?:custom )?gpts?(?![\\p{L}\\d])`,
    'iu'
  ),
  new RegExp(
    `(?<![\\p{L}\\d])gpts?[ \\t:(]+(?:(?:${BETWEEN})[ \\t]+){0,5}(?:${SHARE_WORDS})(?![\\p{L}\\d])`,
    'iu'
  ),
  words(/gpt store|(?:share|publish) (?:it |this )?(?:in|on|to) chatgpt/iu),
  words(
    /(?:anyone|everyone|people|users|jeder|alle) (?:with|mit) (?:the|a|dem|einem) link|only me|nur ich/iu
  )
];
const SHARES_ELSE = words(
  /keys?|tokens?|secrets?|credentials?|passwords?|accounts?|quota|databases?|integrations?|datenbank(?:en)?|schlüssel|passw[oö]rte?r?|konto/iu
);
/** A file tree, or a path with a note behind it: its words name files. */
const IN_TREE = /[├└│]|^[ \t]*(?:[|+`]--|[\w.-]+(?:\/[\w.-]*)+[ \t]+(?:#|–|—|-|←|<-)[ \t])/;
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
  sharing:
    /(?:仅|只)(?:限)?(?:自己|我)|(?:知道|拥有|有)链接的?(?:任何)?人|(?:分享|共享|发布|發佈|發布|公开|公開|私有|私密|私人)[^。！？；\n]{0,10}GPT|GPT[^。！？；\n]{0,10}(?:分享|共享|发布|發佈|發布|公开|公開|私有|私密|私人)/i
};
/** What else people share there: keys, databases, accounts. */
const CHINESE_ELSE = /密钥|密鑰|令牌|数据库|資料庫|账号|帳號|API ?key/i;

/** A heading for it. */
const CHINESE_SHARING = /^[^\p{L}]{0,6}(?:公开|分享|共享|发布|可见性).{0,4}$/u;

/** What stands at the front of a line that is a heading, an entry of a list or a row of a table. */
const LABEL =
  /^[ \t]{0,8}(?:(#{1,6})[ \t]+(\S.*)|\|([^|\n]{1,80})\||(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)?(?:\*\*|__)?([^:：*_|\n]{2,60})(?:\*\*|__)?[:：]|\*\*([^*\n]{2,60})\*\*[ \t]*$)/;

/** The lines of a text. Some editors save `#` and `*` as `\\#` and `\\*`. */
const plainLines = text =>
  text
    .normalize('NFC')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(line => line.slice(0, 400).replace(/\\+([!-/:-@[-`{-~])/g, '$1'));

/** The lines of a text with their labels and the heading they stand below. */
function linesOf(text) {
  const lines = plainLines(text);
  let section = '';
  let isCode = false;
  return lines.map((line, at) => {
    if (/^[ \t]*(?:```|~~~)/.test(line)) isCode = !isCode;
    const [, sign, heading, cell, label, bold] = LABEL.exec(line) ?? [];
    // The first row of a table names its columns.
    const isHeader = cell !== undefined && /^[ \t]*\|[ \t:|-]+$/.test(lines[at + 1] ?? '');
    const title = heading ?? bold;
    if (sign || bold) section = title;
    return {
      line,
      isCode: isCode || IN_TREE.test(line),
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

/** Words around the name of a field in a document: `Suggested description`, `Public name`. */
const AROUND_FIELD = words(
  /suggested|proposed|recommended|public|short|long|final|store|listing|gpt|app|assistant|empfohlene[rsn]?|vorgeschlagene[rsn]?|öffentliche[rsn]?|kurze?|sugerid[ao]s?|recomendad[ao]s?|públic[ao]s?|curt[ao]|cort[ao]|breve|suggérée?|publique|courte|suggerit[ao]|pubblic[ao]/iu
);
/** The field a label names, with such words or without. */
function fieldOfLabel(label) {
  const field = fieldOf(label);
  if (field || !isShort(label, 6)) return field;
  const plain = label
    .replace(/^\d{1,2}[.)][ \t]*/, '')
    .split(/[ \t]+/)
    .filter(word => !AROUND_FIELD.test(word))
    .join(' ');
  return plain ? fieldOf(plain) : undefined;
}
const CATEGORY = words(/categor(?:y|ies|ía|ías|ia|ias|ie)|kategori(?:en?)?|catégories?/iu);
/** `Save → Anyone with the link`: the step of a setup in which people choose who can use the GPT. */
const SHARES_IN_STEP =
  /(?<![\p{L}\d])(?:save|publish|share|sharing|visibility|update|create|speichern|lagre|veröffentlich\p{L}*|teilen|publicar|guardar|salvar|publier|enregistrer|pubblica|salva)(?![\p{L}\d])[^\n]{0,80}(?<![\p{L}\d])(?:only me|just me|anyone|everyone|public(?:ly)?|link|(?:gpt )?store|workspace|private|invite[- ]only|nur ich|jeder|alle|öffentlich|privat|público|privado|todos|enlace|lien|tout le monde|chiunque|pubblico)(?![\p{L}\d])/iu;

/** Whether a line is where a setting stands. */
const TELLS = {
  category: ({ line, label, isCode }) =>
    !isCode &&
    CATEGORY.test(label) &&
    isShort(label, 5) &&
    !/^[ \t]*\|[^|]*\|[ \t`]*(?:string|text)(?![\p{L}\d])/iu.test(line),
  // `name: …` in a piece of code and a row `| name | string |` are about something else.
  name: ({ line, label, isCode }) =>
    !isCode &&
    fieldOfLabel(label) === 'name' &&
    !/^[ \t]*\|[^|]*\|[ \t`]*(?:string|text|str|varchar|required|yes|no)(?![\p{L}\d])/iu.test(line),
  description: ({ label }) => fieldOfLabel(label) === 'description',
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
    fieldOfLabel(label) === 'model' ||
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
    (SIGN_IN_CHOICE.test(line) &&
      (SIGN_IN_QUOTED.test(line) || (SIGN_IN_FIELD.test(line) && isShort(line.trim(), 14)))),
  sharing: ({ line, label, isCode, next }) => {
    if (isCode) return false;
    const plain = line.replace(/[*_`"“”„«»]/g, '');
    const [below, value] = [
      firstOf(next),
      line.slice(line.indexOf(label) + label.length).replace(/^[*_:：|\s]+/, '')
    ];
    return (
      plain
        .split(/[.!?;][ \t]/)
        .some(one => SHARES_THE_GPT.some(way => way.test(one)) && !SHARES_ELSE.test(one)) ||
      (CHINESE.sharing.test(plain) && !CHINESE_ELSE.test(plain)) ||
      CHINESE_SHARING.test(label) ||
      (SHARING.test(label) &&
        isShort(label, 4) &&
        [value, below].some(one => WITH_WHOM.test(one) && !SHARES_ELSE.test(one)))
    );
  }
};

/**
 * The settings a text about a GPT tells of.
 *
 * @param {boolean} [isSetup] - The text is about the setup of the GPT and nothing else, so
 *   "Publish" in it speaks of the GPT.
 * @returns {string[]}
 */
export function settingsIn(text, isSetup = false) {
  const lines = linesOf(text);
  const isStep = ({ line, isCode }) =>
    !isCode && SHARES_IN_STEP.test(line) && !SHARES_ELSE.test(line);
  return Object.keys(TELLS).filter(
    field =>
      lines.some(TELLS[field]) ||
      (isSetup && field === 'sharing' && lines.some(isStep)) ||
      // The words for sharing are tested with what is shared.
      (field !== 'sharing' && lines.some(({ line }) => CHINESE[field]?.test(line) ?? false))
  );
}

/** The settings among them that have a heading of their own. */
export function settingsInHeadings(text) {
  const headings = linesOf(text).filter(({ isHeading }) => isHeading);
  return Object.keys(TELLS).filter(field => headings.some(TELLS[field]));
}

/**
 * Whether a document tells how the action signs in, whatever else it is about:
 * it speaks of a GPT and of its actions, and names the label of the editor.
 */
export const tellsSignIn = text =>
  /(?<![\p{L}\d])(?:custom |chat)?gpts?(?![\p{L}\d])/iu.test(text) &&
  /(?<![\p{L}\d])(?:actions?|openapi|schema|aktionen|acciones|azioni|a(?:ç|c)(?:õ|o)es)(?![\p{L}\d])/iu.test(
    text.normalize('NFC')
  ) &&
  linesOf(text).some(({ line }) => SIGN_IN_QUOTED.test(line) && SIGN_IN_CHOICE.test(line));

/** What has a name of its own beside a GPT. */
const OTHER_THING = words(
  /servers?|mcp|skills?|collections?|librar(?:y|ies)|awesome|plugins?|packages?|sdks?|cli|(?:custom )?gpts|list of|sammlung|bibliothek|servidor(?:es)?|serveur|colección|coleção|raccolta/iu
);
/** What only holds the files: a README about it can still be about one GPT. */
const HOLDER = words(/repositor(?:y|ies)|repo|templates?|prompts|vorlagen/iu);
const REPOSITORY = words(
  /repositor(?:y|ies)|repo|source files|quelldateien|repositório|repositorio|dépôt/iu
);
const ONE_GPT = words(/(?:custom )?gpt/iu);
/** `This repository contains …` speaks of the files, also when the GPT is one of them. */
const TELLS_OF_FILES =
  /^(?:in )?(?:the|this|these|das|dieses|diese|este|esta|ce|cette|questo|questa)?[ \t]*(?:git(?:hub)? )?(?:repositor(?:y|ies)|repo|project|folder|directory|package|files?|projekt|ordner|verzeichnis|dateien|repositório|repositorio|projeto|proyecto|dépôt|dossier)[ \t,]+(?:(?:also|you|will|find|sie|finden)[ \t]+)*(?:contains?|holds?|includes?|provides?|hosts?|has|have|stores?|collects?|is for|you|sie|enthält|enthalten|umfasst|cont[eé]m|contiene|contient)(?![\p{L}\d])/iu;

/** A text whose first noun is a server or a collection. `Trip GPT with its server` starts with the GPT. */
function isOther(text) {
  const at = text.search(OTHER_THING);
  const gpt = text.search(ONE_GPT);
  if (at >= 0) return gpt < 0 || at < gpt;
  return gpt < 0 && HOLDER.test(text);
}

/** No sentence: a badge, a link, a rule, bold words alone, `Status: draft`. */
const NO_SENTENCE =
  /^(?:[^\p{L}\d]*$|[[!<|]|https?:|(?:\*\*|__)[^*]*(?:\*\*|__)[ \t]*$|[^\p{L}\d]{0,6}[^:：.!?]{1,40}[:：](?!\/\/)|(?:[-+•]|\d{1,3}[.)])[ \t])/u;
/** How a description of a GPT starts: with an article, or with what it does. */
const DESCRIBES =
  /^(?:(?:an?|this|your|ein|eine|dieser|dieses|un|une|ce|cet|este|esta|uma?|questo|questa)[ \t]|(?:help|plan|creat|writ|generat|turn|analy[sz]|answer|find|get|build|mak|explain|transform|convert|guid|assist|provid|summari[sz]|review|translat|design|draft|teach|learn|track|search|draw|manag|recommend|suggest|support|connect|chat|ask|coach|check|prepar|compar|simplif|automat)(?:e?s|e|i?es|y|ed)?[ \t]|(?:hilft|erstellt|schreibt|plant|beantwortet|unterstützt|aide|crée|ayuda|crea|ajuda|cria|aiuta)[ \t])/iu;
/** `a custom GPT that plans`, wherever it stands in the sentence. */
const GPT_THAT = words(
  /(?:custom |personalised |personalized |own )?gpt,? (?:that|which|who|for|to|designed|built|made|der|das|die|für|zum|zur|que|pour|qui|para|per|che)/iu
);
/** A heading right below the title with what a README starts with. */
const ABOUT = words(
  /about|overview|introduction|intro|summary|purpose|what|description|über|überblick|einführung|beschreibung|sobre|resumen|resumo|visão geral|introdução|à propos|présentation|panoramica/iu
);

/** The headings of a README, its title, and its first sentence, or `''` for each. */
function startOf(text) {
  const lines = plainLines(text)
    .slice(0, 80)
    .map(line => line.trim());
  const headingAt = at => {
    if (at >= lines.length) return '';
    const [, own] =
      /^#{1,6}[ \t]*([^#\s].*?)[ \t#]*$/.exec(lines[at]) ??
      /^<h[1-3][^<>]*>([^<>]+)<\/h[1-3]>$/i.exec(lines[at]) ??
      [];
    if (own) return own;
    const isUnderlined = /^(?:={3,}|-{3,})$/.test(lines[at + 1] ?? '');
    return isUnderlined && /[\p{L}\d]/u.test(lines[at]) ? lines[at] : '';
  };
  let title = '';
  let words = [];
  for (let at = 0; at < lines.length; at += 1) {
    const heading = headingAt(at);
    if (words.length > 0 && (heading || !lines[at] || NO_SENTENCE.test(lines[at]))) break;
    if (heading) {
      // Below a second heading stands something else, unless it is called so.
      if (title && !ABOUT.test(heading)) break;
      title ||= heading;
    } else if (lines[at] && !NO_SENTENCE.test(lines[at])) words.push(lines[at]);
  }
  const sentence = words
    .map(line => line.replace(/^>[ \t]*/, ''))
    .join(' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^[\]]{1,120})\]\([^()\s]{0,300}\)/g, '$1')
    .trim();
  return {
    title: title.replace(/\*\*|__|`/g, '').trim(),
    sentence: sentence.split(/(?<=[.!?])[ \t]/)[0]
  };
}

/** Whether a README is about a server or a collection, by its start or by most of its headings. */
export function isAboutElse(text) {
  const { title, sentence } = startOf(text);
  if (isOther(title)) return true;
  const isGpt = ONE_GPT.test(title) || GPT_THAT.test(sentence);
  if (isOther(sentence) && !isGpt) return true;
  const headings = linesOf(text).filter(({ line, isCode }) => !isCode && /^#{1,6}[ \t]/.test(line));
  const others = headings.filter(({ label }) => isOther(label)).length;
  return (
    !isGpt && others > 1 && others > headings.filter(({ label }) => ONE_GPT.test(label)).length
  );
}

/**
 * The title of a README when it can be the name of the GPT: not that of a
 * server or a collection. `''` otherwise.
 */
export const titleOf = text => (isAboutElse(text) ? '' : startOf(text).title);

/** Whether a README starts with a sentence that says what the GPT does. */
export function hasOpening(text, name) {
  const { title, sentence } = startOf(text);
  if (sentence.length < 20 || sentence.length > 400 || /\?$/.test(sentence)) return false;
  if (TELLS_OF_FILES.test(sentence)) return false;
  if (REPOSITORY.test(sentence) && !GPT_THAT.test(sentence)) return false;
  if (GPT_THAT.test(sentence) && !isOther(sentence)) return true;
  if (isAboutElse(text) || isOther(sentence)) return false;
  // `Trip Desk – a custom GPT` is called Trip Desk.
  const [short] = title.split(/[ \t][-–—|:(]|:/);
  const isNamed = [name, title, short].some(
    one => one.trim().length > 3 && sentence.toLowerCase().includes(one.trim().toLowerCase())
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

const ADDS = words(
  /add|append|paste|insert|put|place|copy|include|attach|goes|belongs|einfügen|füge[nt]?|ergänz\p{L}*|anhängen|kopier\p{L}*|setze[nt]?|gehört|adicione|cole|insira|añad\p{L}*|agreg\p{L}*|peg\p{L}+|ajout\p{L}+|coll\p{L}+|aggiung\p{L}+|incoll\p{L}+/iu
);
/** `at the bottom of`, `am Ende der`: words that follow name what the text is added to. */
const PLACE_OF =
  /(?<![\p{L}\d])(?:(?:bottom|end|top|beginning|start|front) (?:of|in|to)|(?:ende|anfang|schluss) (?:der|des|von|ihrer|deiner|in)|(?:final|fim|início|principio|inicio|fin|début|fine|inizio) (?:das|dos|do|da|de|del|des|du|delle|della))(?![\p{L}\d])/giu;
const INSTRUCTIONS = words(
  /(?:system|custom|gpt)?instructions?|(?:system)?prompts?|(?:system)?anweisung(?:en)?|instruktionen|instruções|instrucciones|istruzioni|consignes/iu
);
/** A text for the end of each answer is one for the model. */
const EACH_ANSWER = words(
  /each|every|answers?|responses?|repl(?:y|ies)|conversations?|chats?|messages?|jeder|antwort(?:en)?/iu
);

/**
 * Whether a document is a text to put at the start or the end of the instructions.
 *
 * @param {string} [file] - The name of the file with the instructions, which can stand for them.
 */
export function isAddition(text, file = '') {
  // Only letters and digits count: names stand in marks, and lines break anywhere.
  const plain = one =>
    one
      .toLowerCase()
      .replace(/[^\p{L}\d]+/gu, ' ')
      .trim();
  const name = plain(file.replace(/\.[a-z\d]{1,8}$/i, ''));
  return text
    .normalize('NFC')
    .slice(0, 100_000)
    .split(/\n[ \t]*\r?\n|[.!?:](?=\s)/)
    .map(plain)
    .some(sentence => {
      if (!ADDS.test(sentence)) return false;
      const isTarget = part =>
        !EACH_ANSWER.test(part) &&
        (INSTRUCTIONS.test(part) || (name.length > 3 && ` ${part} `.includes(` ${name} `)));
      const isAt = [...sentence.matchAll(PLACE_OF)].some(({ 0: all, index }) =>
        isTarget(sentence.slice(index + all.length, index + all.length + 90))
      );
      const [, to = ''] =
        /(?<![\p{L}\d])append(?![\p{L}\d]).{0,90}? to (.{1,60})/u.exec(sentence) ?? [];
      return isAt || isTarget(to);
    });
}

/** Whether the first lines of a text say where to paste it: `Copy this into the Instructions field`. */
export const startsWithPasteNote = text =>
  text
    .split(/\r?\n/)
    .filter(line => line.trim())
    .slice(0, 4)
    .some(line => PASTE_NOTE.test(line.slice(0, 400)));
const PASTE_NOTE =
  /(?<![\p{L}\d])(?:paste|copy|kopier\p{L}*|füge[nt]?|cole|copie[rz]?|copia|pega|incolla)(?![\p{L}\d])[^\n]{0,120}(?<![\p{L}\d])(?:instructions?|anweisungen|instruções|instrucciones|istruzioni|gpt|chatgpt|builder|editor)(?![\p{L}\d])/iu;
