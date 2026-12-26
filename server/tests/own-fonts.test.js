// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Fonts an admin uploads (`services/documents/fonts/`): where they are kept, what is refused, and
 * that a translated PDF is written with them.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { findFont } from '../services/documents/fonts/fontNames.js';
import {
  addOwnFont,
  deleteOwnFont,
  listOwnFonts,
  ownFontsFor
} from '../services/documents/fonts/ownFonts.js';
import { buildDocument, readDocument } from '../services/translation/documentEngine.js';
import { fontMaker } from '../services/translation/engine/pdfFonts.js';
import { bootstrapStorage, shutdownStorageBootstrap } from '../storage/bootstrap.js';
import { textsOf } from './helpers/pdfFixture.js';
import { startFakeS3Server } from './support/fakeS3Server.js';

const require = createRequire(import.meta.url);
/** Styles of free fonts the server does not write with on its own. */
const file = (name, face) => {
  const folder = path.dirname(require.resolve(`@expo-google-fonts/${name}/package.json`));
  const family = { roboto: 'Roboto', 'open-sans': 'OpenSans' }[name];
  return readFileSync(path.join(folder, face, `${family}_${face}.ttf`));
};
const MEDIUM = file('roboto', '500Medium');
const LIGHT = file('open-sans', '300Light');
const refusedWith = code => error => error.code === code;

/** The same file with other rights: `fsType` of its OS/2 table. */
function withRights(bytes, fsType) {
  const copy = Buffer.from(bytes);
  const tables = copy.readUInt16BE(4);
  for (let at = 12; at < 12 + tables * 16; at += 16) {
    if (copy.toString('latin1', at, at + 4) === 'OS/2') {
      copy.writeUInt16BE(fsType, copy.readUInt32BE(at + 8) + 8);
    }
  }
  return copy;
}

async function pdfIn(fontBytes, text) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontMaker);
  const font = await doc.embedFont(fontBytes, { subset: true });
  doc.addPage([595, 842]).drawText(text, { x: 60, y: 700, size: 14, font });
  return Buffer.from(await doc.save());
}

for (const backend of ['disk', 'S3']) {
  describe(`uploaded fonts on ${backend}`, () => {
    let dir;
    let s3 = null;

    before(async () => {
      await shutdownStorageBootstrap();
      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-fonts-'));
      if (backend === 'S3') s3 = await startFakeS3Server({ buckets: ['ihub-test'] });
      await bootstrapStorage({
        storage: {
          provider: 'filesystem',
          filesystem: { baseDir: path.join(dir, 'data'), flushIntervalMs: 25 },
          ...(s3 && {
            blobs: {
              provider: 's3',
              s3: {
                endpoint: s3.endpoint,
                bucket: 'ihub-test',
                accessKeyId: s3.accessKeyId,
                secretAccessKey: s3.secretAccessKey
              }
            }
          })
        }
      });
    });

    after(async () => {
      await shutdownStorageBootstrap();
      await s3?.close();
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const filesOnDisk = async () =>
      (await fs.readdir(path.join(dir, 'data'), { recursive: true })).filter(name =>
        name.includes('font-files')
      );

    it('keeps the file there, and says what the font is', async () => {
      const font = await addOwnFont(MEDIUM);
      assert.deepEqual(
        [font.family, font.style, font.postscriptName, font.weight, font.isBold, font.isItalic],
        ['Roboto', 'Medium', 'Roboto-Medium', 500, false, false]
      );
      assert.deepEqual(await listOwnFonts(), [font]);
      if (s3) {
        const stored = s3.rawObjects('ihub-test', '').filter(({ key }) => /font-files/.test(key));
        assert.equal(stored.length, 1);
        assert.deepEqual(await filesOnDisk(), []);
      } else assert.ok((await filesOnDisk()).length > 0);
    });

    it('writes a translated PDF with it', async () => {
      const original = await pdfIn(MEDIUM, 'Costs');
      const { segments, fonts } = await readDocument('pdf', original);
      assert.match(fonts[0], /^Roboto-Medium/);
      const [loaded] = await ownFontsFor(fonts);
      assert.ok(loaded.bytes.equals(MEDIUM));
      const { buffer } = await buildDocument(
        'pdf',
        original,
        [[segments[0].id, 'Größe']],
        'de',
        fonts
      );
      const [{ texts }] = await textsOf(buffer);
      const written = texts.find(({ text }) => text.includes('Größe'));
      assert.match(written.font, /^Roboto-Medium/);
    });

    it('does not load a font the file does not name', async () => {
      assert.deepEqual(await ownFontsFor(['Calibri', 'RobotoMono-Regular']), []);
      assert.deepEqual(await ownFontsFor([]), []);
    });

    it('refuses the same font twice, and deletes it with its file', async () => {
      await assert.rejects(addOwnFont(MEDIUM), refusedWith('CONFLICT'));
      const [{ id }] = await listOwnFonts();
      await deleteOwnFont(id);
      assert.deepEqual(await listOwnFonts(), []);
      if (s3) assert.ok(!s3.rawObjects('ihub-test', '').some(({ key }) => key.includes(id)));
      await assert.rejects(deleteOwnFont(id), refusedWith('NOT_FOUND'));
      await assert.rejects(deleteOwnFont('../x'), refusedWith('NOT_FOUND'));
    });

    it('refuses what is no font or must not go into a document', async () => {
      const damaged = Buffer.concat([MEDIUM.subarray(0, 200), Buffer.alloc(500)]);
      for (const bytes of [Buffer.from('wOF2 and more'), Buffer.from('%PDF-1.7'), damaged]) {
        await assert.rejects(addOwnFont(bytes), refusedWith('BAD_REQUEST'));
      }
      await assert.rejects(addOwnFont(withRights(LIGHT, 0x0002)), /does not allow/);
      await assert.rejects(addOwnFont(withRights(LIGHT, 0x0100)), /only as a whole/);
      assert.deepEqual(await listOwnFonts(), []);
      const readOnly = await addOwnFont(withRights(LIGHT, 0x0004));
      assert.equal(readOnly.family, 'Open Sans');
    });
  });
}

describe('which uploaded font a document means', () => {
  const font = (family, postscriptName, weight = 400, isItalic = false) => ({
    family,
    postscriptName,
    weight,
    isItalic,
    isBold: weight >= 600
  });
  const fonts = [
    font('Frutiger LT Std', 'FrutigerLTStd-Light', 300),
    font('Frutiger LT Std', 'FrutigerLTStd-Roman'),
    font('Frutiger LT Std', 'FrutigerLTStd-Black', 900),
    font('Frutiger LT Std', 'FrutigerLTStd-Bold', 700),
    font('Inter', 'Inter-Regular')
  ];
  const found = (name, isBold = false, isItalic = false) =>
    findFont(fonts, { name, isBold, isItalic })?.postscriptName;

  it('takes the exact one, else the nearest weight', () => {
    assert.equal(found('FrutigerLTStd-Light'), 'FrutigerLTStd-Light');
    assert.equal(found('FrutigerLTStd-Medium'), 'FrutigerLTStd-Roman');
    assert.equal(found('Frutiger LT Std,Bold', true), 'FrutigerLTStd-Bold');
    assert.equal(found('FrutigerLTStd-Black', true), 'FrutigerLTStd-Black');
  });

  it('leaves a style that is not there and another family to the free fonts', () => {
    assert.equal(found('FrutigerLTStd-Italic', false, true), undefined);
    assert.equal(found('Interstate-Regular'), undefined);
    assert.equal(found('FrutigerLTStd-Condensed'), undefined);
    assert.equal(found(''), undefined);
  });
});
