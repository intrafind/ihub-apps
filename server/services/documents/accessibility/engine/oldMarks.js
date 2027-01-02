// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * What the marks of the old structure say.
 *
 * @module services/documents/accessibility/engine/oldMarks
 */
import { PDFNumber } from 'pdf-lib';
import { latin } from './fonts/bytes.js';
import { bytesOfString } from './fontUsage.js';
import { dictAt, name, textAt } from './pdfObjects.js';

/** Bytes of a text string: two bytes a letter behind a mark, else one. */
function decode(bytes) {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes[0] === 0xef && bytes[1] === 0xbb) return new TextDecoder().decode(bytes);
  return new TextDecoder('windows-1252').decode(bytes);
}

/** What the properties of a mark say, written there or named in the resources. */
export function readMark(bytes, operands, resources) {
  const named = operands.length === 2 && operands[1].name;
  if (named) {
    const dict = dictAt(dictAt(resources, 'Properties'), named);
    const mcid = dict?.lookup(name('MCID'));
    return {
      mcid: mcid instanceof PDFNumber ? mcid.asNumber() : null,
      words: textAt(dict, 'ActualText')
    };
  }
  const valueOf = key => {
    const at = operands.findIndex(operand => operand.type === 'name' && operand.name === key);
    return at < 1 ? null : operands[at + 1];
  };
  const mcid = valueOf('MCID');
  const words = valueOf('ActualText');
  return {
    mcid: mcid?.type === 'value' ? Number(latin(bytes, mcid.start, mcid.end)) : null,
    words: words?.type === 'string' ? decode(bytesOfString(bytes, words.start, words.end)) : ''
  };
}
