// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * XML as a plain object, for configuration files of other products. Small on
 * purpose: elements, attributes, text and CDATA. A document type is refused
 * and no entity but the five of XML itself and numeric ones is replaced, so a
 * file can neither blow up nor pull in another one.
 *
 * - `<a>x</a>` → `{ a: 'x' }`
 * - `<a b="1"><c>2</c><c>3</c></a>` → `{ a: { '@b': '1', c: ['2', '3'] } }`
 * - text beside attributes or elements → `#text`
 *
 * Text is kept as written, except that the line breaks and spaces between
 * elements are left out. Comments and processing instructions are skipped.
 *
 * @module shared/switchover/xml
 */

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const MAX_DEPTH = 200;
const NAME = /^[^\s/>=<"'&]+/;
const ATTRIBUTE = /^\s*([^\s/>=<"'&]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/;

function decode(text) {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|([a-z][\w.-]*));?/gi,
    (whole, hex, decimal, name) => {
      if (!whole.endsWith(';')) throw new Error('Not valid XML: a "&" without an entity.');
      if (name) {
        if (Object.hasOwn(NAMED, name)) return NAMED[name];
        throw new Error(`Not valid XML: the entity ${whole} is not defined.`);
      }
      const code = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
      if (code > 0x10ffff) throw new Error(`Not valid XML: ${whole} is no character.`);
      return String.fromCodePoint(code);
    }
  );
}

/** Add a child or an attribute; a second one of the same name makes a list. */
function put(target, name, value) {
  if (Object.hasOwn(target, name)) {
    if (Array.isArray(target[name])) target[name].push(value);
    else target[name] = [target[name], value];
    return;
  }
  // Not `target[name] =`: an element called `__proto__` is an element too.
  Object.defineProperty(target, name, {
    value,
    enumerable: true,
    configurable: true,
    writable: true
  });
}

function finish({ attributes, children, text }) {
  const hasChildren = Object.keys(children).length > 0;
  const kept = hasChildren || !text.trim() ? text.trim() : text;
  if (!hasChildren && Object.keys(attributes).length === 0) return kept;
  const value = {};
  for (const [name, attribute] of Object.entries(attributes)) put(value, `@${name}`, attribute);
  for (const [name, child] of Object.entries(children)) put(value, name, child);
  if (kept) put(value, '#text', kept);
  return value;
}

/**
 * @param {string} source
 * @returns {object} `{ [root element]: value }`
 * @throws {Error} When the text is not well-formed, or has a document type.
 */
export function parseXml(source) {
  const text = String(source).replace(/^\uFEFF/, '');
  const root = {};
  const stack = [];
  let at = 0;

  const append = piece => {
    if (stack.length > 0) stack[stack.length - 1].text += piece;
    else if (piece.trim()) throw new Error('Not valid XML: text outside the root element.');
  };
  const skipTo = (end, from) => {
    const found = text.indexOf(end, from);
    if (found < 0) throw new Error(`Not valid XML: "${end}" is missing.`);
    return found;
  };
  const close = element => {
    const value = finish(element);
    if (stack.length > 0) put(stack[stack.length - 1].children, element.name, value);
    else if (Object.keys(root).length > 0) throw new Error('Not valid XML: two root elements.');
    else put(root, element.name, value);
  };

  while (at < text.length) {
    const open = text.indexOf('<', at);
    if (open < 0) {
      append(decode(text.slice(at)));
      break;
    }
    if (open > at) append(decode(text.slice(at, open)));
    if (text.startsWith('<!--', open)) {
      at = skipTo('-->', open + 4) + 3;
    } else if (text.startsWith('<![CDATA[', open)) {
      const end = skipTo(']]>', open + 9);
      append(text.slice(open + 9, end));
      at = end + 3;
    } else if (text.startsWith('<?', open)) {
      at = skipTo('?>', open + 2) + 2;
    } else if (text.startsWith('<!', open)) {
      throw new Error('XML with a document type is not read.');
    } else if (text.startsWith('</', open)) {
      const end = skipTo('>', open);
      const name = text.slice(open + 2, end).trim();
      const element = stack.pop();
      if (element?.name !== name) throw new Error(`Not valid XML: unexpected </${name}>.`);
      close(element);
      at = end + 1;
    } else {
      const name = NAME.exec(text.slice(open + 1, open + 300))?.[0];
      if (!name) throw new Error('Not valid XML: a "<" without an element.');
      const element = { name, attributes: {}, children: {}, text: '' };
      at = open + 1 + name.length;
      for (;;) {
        // Only up to the next tag: an attribute value holds no "<".
        const next = text.indexOf('<', at);
        const match = ATTRIBUTE.exec(text.slice(at, next < 0 ? undefined : next));
        if (!match) break;
        if (Object.hasOwn(element.attributes, match[1])) {
          throw new Error(`Not valid XML: ${match[1]} stands twice in <${name}>.`);
        }
        put(element.attributes, match[1], decode(match[2] ?? match[3]));
        at += match[0].length;
      }
      const end = /^\s*(\/?)>/.exec(text.slice(at, at + 1000));
      if (!end) throw new Error(`Not valid XML: <${name}> is not closed.`);
      at += end[0].length;
      if (end[1]) close(element);
      else if (stack.push(element) > MAX_DEPTH) throw new Error('This XML is nested too deeply.');
    }
  }
  if (stack.length > 0) throw new Error(`Not valid XML: </${stack.pop().name}> is missing.`);
  if (Object.keys(root).length === 0) throw new Error('Not valid XML: no element.');
  return root;
}
