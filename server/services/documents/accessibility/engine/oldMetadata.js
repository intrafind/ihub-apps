// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What stands in the metadata of a file besides the few entries the repair
 * writes itself: the mark of an electronic invoice, rights, the history of the
 * document. It stays.
 *
 * @module services/documents/accessibility/engine/oldMetadata
 */
const RDF = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XML = 'http://www.w3.org/XML/1998/namespace';
export const UA = 'http://www.aiim.org/pdfua/ns/id/';
export const ARCHIVE = 'http://www.aiim.org/pdfa/ns/id/';
const EXTENSION = 'http://www.aiim.org/pdfa/ns/extension/';
/** More is a picture of the first page or damage, and nobody misses it. */
const LONGEST = 2 * 1024 * 1024;

const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([\w.-]+(?::[\w.-]+)?)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|<|[^<]+/g;
const ATTRIBUTE = /([\w.:-]+)\s*=\s*("[^"<]*"|'[^'<]*')/g;
const ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i;

/** A small reader that refuses what is not well formed: a broken entry would break the rest. */
function readXml(text) {
  const root = { children: [], spaces: { xml: XML } };
  const open = [root];
  for (const [token, isEnd, name, attributes, isEmpty] of text.matchAll(TOKEN)) {
    const parent = open.at(-1);
    if (name) {
      if (isEnd) {
        if (open.length < 2 || open.pop().name !== name) return null;
        continue;
      }
      const own = [...attributes.matchAll(ATTRIBUTE)].map(([, key, value]) => ({ key, value }));
      const spaces = { ...parent.spaces };
      for (const { key, value } of own) {
        if (key === 'xmlns') spaces[''] = value.slice(1, -1);
        else if (key.startsWith('xmlns:')) spaces[key.slice(6)] = value.slice(1, -1);
      }
      const node = { name, attributes: own, spaces, children: [] };
      if (ENTITY.test(attributes)) return null;
      parent.children.push(node);
      if (open.length > 100) return null;
      if (!isEmpty) open.push(node);
    } else if (token === '<') return null;
    else if (!token.startsWith('<')) {
      if (ENTITY.test(token)) return null;
      if (parent !== root) parent.children.push(token);
    } else if (token.startsWith('<![CDATA[')) parent.children.push(token);
  }
  return open.length === 1 ? root : null;
}

/** `[namespace, name]` of an element or an attribute; undefined for a prefix nobody explains. */
function fullName(name, spaces) {
  const [prefix, local] = name.includes(':') ? name.split(':') : ['', name];
  return [spaces[prefix], local];
}

const isOne = (node, space, local) => {
  if (typeof node === 'string') return false;
  const [own, name] = fullName(node.name, node.spaces);
  return own === space && name === local;
};

const isKnownIn = node =>
  typeof node === 'string' ||
  (fullName(node.name, node.spaces)[0] !== undefined &&
    node.attributes.every(
      ({ key }) => key.startsWith('xmlns') || !key.includes(':') || fullName(key, node.spaces)[0]
    ) &&
    node.children.every(isKnownIn));

/** With every namespace written out, because the elements around it are gone. */
function written(node, outer = {}) {
  if (typeof node === 'string') return node;
  const names = Object.entries(node.spaces)
    .filter(([prefix, space]) => prefix !== 'xml' && outer[prefix] !== space)
    .map(([prefix, space]) => ` xmlns${prefix ? `:${prefix}` : ''}="${space}"`);
  const own = node.attributes
    .filter(({ key }) => key !== 'xmlns' && !key.startsWith('xmlns:'))
    .map(({ key, value }) => ` ${key}=${value}`);
  const inner = node.children.map(child => written(child, node.spaces)).join('');
  return `<${node.name}${names.join('')}${own.join('')}>${inner}</${node.name}>`;
}

function find(node, space, local) {
  for (const child of node.children || []) {
    if (typeof child === 'string') continue;
    const found = isOne(child, space, local) ? child : find(child, space, local);
    if (found) return found;
  }
  return null;
}

/** Whether an explanation is the one of the PDF/UA mark, which the repair writes itself. */
const describesUa = node =>
  node.children.some(child =>
    typeof child === 'string' ? child.trim() === UA : describesUa(child)
  );

/**
 * An entry with parts of its own may carry marks of RDF only. `xmpMM:parseType` instead of
 * `rdf:parseType` makes the whole of the metadata unreadable: it is what the author meant.
 *
 * @returns {Object|null} The entry as RDF has it, or null when it cannot be saved.
 */
function readable(node) {
  if (typeof node === 'string') return node;
  const children = node.children.map(readable);
  if (children.includes(null)) return null;
  if (isOne(node, RDF, 'Description') || !children.some(child => typeof child !== 'string')) {
    return { ...node, children };
  }
  const prefix = Object.entries(node.spaces).find(([, space]) => space === RDF)?.[0];
  const attributes = node.attributes.map(attribute => {
    const { key, value } = attribute;
    if (key.startsWith('xmlns') || !key.includes(':')) return attribute;
    const [space, local] = fullName(key, node.spaces);
    if (space === RDF || space === XML) return attribute;
    return local === 'parseType' && prefix ? { key: `${prefix}:parseType`, value } : null;
  });
  return attributes.includes(null) ? null : { ...node, attributes, children };
}

/**
 * @param {string} text - The old metadata.
 * @param {(space: string, name: string) => boolean} isOurs - Whether the repair writes an entry.
 * @returns {{ blocks: string[], schemas: string[] }} `blocks`: descriptions to put beside ours.
 *   `schemas`: explanations of foreign entries for PDF/A, which may stand in one list only.
 */
export function keptMetadata(text, isOurs) {
  const nothing = { blocks: [], schemas: [] };
  if (text.length > LONGEST || /<!DOCTYPE/i.test(text)) return nothing;
  const xml = readXml(text);
  const rdf = xml && find(xml, RDF, 'RDF');
  if (!rdf) return nothing;
  const [blocks, schemas] = [[], []];
  for (const block of rdf.children) {
    if (!isOne(block, RDF, 'Description')) continue;
    const isForeign = (name, spaces) => {
      const [space, local] = fullName(name, spaces);
      return space !== undefined && !isOurs(space, local);
    };
    const attributes = block.attributes.filter(
      ({ key }) =>
        key.includes(':') &&
        !key.startsWith('xmlns:') &&
        fullName(key, block.spaces)[0] !== RDF &&
        isForeign(key, block.spaces)
    );
    const children = [];
    for (const child of block.children) {
      if (typeof child === 'string' || !isKnownIn(child)) continue;
      if (isOne(child, EXTENSION, 'schemas')) {
        const bag = child.children.find(entry => isOne(entry, RDF, 'Bag'));
        for (const entry of bag?.children || []) {
          if (isOne(entry, RDF, 'li') && !describesUa(entry)) schemas.push(written(entry));
        }
      } else if (isForeign(child.name, child.spaces)) children.push(readable(child));
    }
    const kept = children.filter(Boolean);
    if (!attributes.length && !kept.length) continue;
    // All descriptions of a file must be about the same thing.
    const about = Object.entries(block.spaces).find(([, space]) => space === RDF)[0];
    blocks.push(
      written({
        ...block,
        attributes: [{ key: `${about}:about`, value: '""' }, ...attributes],
        children: kept
      })
    );
  }
  return { blocks, schemas };
}
