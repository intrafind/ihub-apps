// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * TokenStorageService encryption — unit tests.
 *
 * encryptTokens/decryptTokens store OAuth access/refresh tokens for
 * Office365/GoogleDrive/Nextcloud integrations. They now use authenticated
 * AES-256-GCM. The old unauthenticated AES-256-CBC format is rejected.
 */
import crypto from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { jest } from '@jest/globals';
import tokenStorage from '../services/TokenStorageService.js';
import { initMasterKeyOrExit } from '../startup/bootstrap.js';

const VALID_HEX_KEY = 'a'.repeat(64);

describe('TokenStorageService token encryption', () => {
  const originalKey = tokenStorage.encryptionKey;

  beforeAll(() => {
    tokenStorage.encryptionKey = VALID_HEX_KEY;
  });

  afterAll(() => {
    tokenStorage.encryptionKey = originalKey;
  });

  test('round-trips tokens using authenticated AES-256-GCM', () => {
    const tokens = { accessToken: 'at-1', refreshToken: 'rt-1', expiresIn: 3600 };
    const encrypted = tokenStorage.encryptTokens(tokens, 'user-1', 'office365');

    expect(encrypted.algorithm).toBe('aes-256-gcm');
    expect(encrypted.authTag).toEqual(expect.any(String));

    const decrypted = tokenStorage.decryptTokens(encrypted, 'user-1', 'office365');
    expect(decrypted).toEqual(tokens);
  });

  test('rejects tokens stored in the legacy unauthenticated AES-256-CBC format', () => {
    // Hand-build a payload the way the old encryptTokens() used to.
    const key = Buffer.from(VALID_HEX_KEY, 'hex');
    const iv = crypto.randomBytes(16);
    const userId = 'user-legacy';
    const serviceName = 'office365';
    const context = crypto.createHash('sha256').update(`${userId}:${serviceName}`).digest();

    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    const tokens = { accessToken: 'legacy-at', refreshToken: 'legacy-rt' };
    let encrypted = cipher.update(
      JSON.stringify({ ...tokens, context: context.toString('hex') }),
      'utf8',
      'hex'
    );
    encrypted += cipher.final('hex');

    const legacyPayload = {
      encrypted,
      iv: iv.toString('hex'),
      userId,
      serviceName,
      contextHash: context.toString('hex')
      // no `algorithm`/`authTag` — matches what pre-fix encryptTokens() wrote
    };

    expect(() => tokenStorage.decryptTokens(legacyPayload, userId, serviceName)).toThrow(
      'Failed to decrypt tokens'
    );
  });

  test('rejects a GCM payload whose ciphertext has been tampered with', () => {
    const tokens = { accessToken: 'at-2', refreshToken: 'rt-2' };
    const encrypted = tokenStorage.encryptTokens(tokens, 'user-2', 'nextcloud');

    const tampered = {
      ...encrypted,
      encrypted:
        encrypted.encrypted.slice(0, -2) + (encrypted.encrypted.slice(-2) === '00' ? '11' : '00')
    };

    expect(() => tokenStorage.decryptTokens(tampered, 'user-2', 'nextcloud')).toThrow(
      'Failed to decrypt tokens'
    );
  });

  test('rejects a GCM payload whose auth tag has been tampered with', () => {
    const tokens = { accessToken: 'at-3', refreshToken: 'rt-3' };
    const encrypted = tokenStorage.encryptTokens(tokens, 'user-3', 'googledrive');

    const tampered = {
      ...encrypted,
      authTag: encrypted.authTag.slice(0, -2) + (encrypted.authTag.slice(-2) === '00' ? '11' : '00')
    };

    expect(() => tokenStorage.decryptTokens(tampered, 'user-3', 'googledrive')).toThrow(
      'Failed to decrypt tokens'
    );
  });

  test('rejects a GCM payload whose auth tag has been truncated', () => {
    // Node accepts a shortened tag (4-16 bytes) unless authTagLength is pinned, so the
    // first 4 bytes of a genuine tag would otherwise pass verification.
    const tokens = { accessToken: 'at-5', refreshToken: 'rt-5' };
    const encrypted = tokenStorage.encryptTokens(tokens, 'user-5', 'office365');
    expect(encrypted.authTag).toHaveLength(32); // 16 bytes, hex

    const truncated = { ...encrypted, authTag: encrypted.authTag.slice(0, 8) };

    expect(() => tokenStorage.decryptTokens(truncated, 'user-5', 'office365')).toThrow(
      'Failed to decrypt tokens'
    );
  });

  test('rejects an encryptString payload whose auth tag has been truncated', () => {
    const encrypted = tokenStorage.encryptString('secret-value');
    // ENC[iv:...,data:...,tag:...] - shorten the tag to its first 4 bytes
    const truncated = encrypted.replace(/(tag:)([A-Za-z0-9+/=]+)/, (_m, p, tag) => {
      const bytes = Buffer.from(tag, 'base64');
      expect(bytes).toHaveLength(16);
      return p + bytes.subarray(0, 4).toString('base64');
    });

    expect(truncated).not.toBe(encrypted);
    expect(() => tokenStorage.decryptString(truncated)).toThrow();
  });

  test('rejects tokens encrypted for a different user/service context', () => {
    const tokens = { accessToken: 'at-4' };
    const encrypted = tokenStorage.encryptTokens(tokens, 'user-4', 'office365');

    expect(() => tokenStorage.decryptTokens(encrypted, 'user-4', 'nextcloud')).toThrow(
      'Failed to decrypt tokens'
    );
  });
});

describe('TokenStorageService.initializeEncryptionKey env var validation', () => {
  const originalEnvKey = process.env.TOKEN_ENCRYPTION_KEY;
  const originalKey = tokenStorage.encryptionKey;

  afterEach(() => {
    if (originalEnvKey === undefined) {
      delete process.env.TOKEN_ENCRYPTION_KEY;
    } else {
      process.env.TOKEN_ENCRYPTION_KEY = originalEnvKey;
    }
    tokenStorage.encryptionKey = originalKey;
  });

  test('accepts a valid 64-character hex key', async () => {
    process.env.TOKEN_ENCRYPTION_KEY = VALID_HEX_KEY;
    await tokenStorage.initializeEncryptionKey();
    expect(tokenStorage.encryptionKey).toBe(VALID_HEX_KEY);
  });

  test('throws on a malformed (non-hex/wrong-length) key instead of limping along', async () => {
    process.env.TOKEN_ENCRYPTION_KEY = 'not-a-valid-hex-key';
    await expect(tokenStorage.initializeEncryptionKey()).rejects.toThrow(/64-character hex string/);
  });

  test('records the env key source and a fingerprint that is not the key', async () => {
    process.env.TOKEN_ENCRYPTION_KEY = VALID_HEX_KEY;
    await tokenStorage.initializeEncryptionKey();
    expect(tokenStorage.keySource).toBe('env');
    const fingerprint = tokenStorage.getKeyFingerprint();
    expect(fingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(fingerprint).not.toContain(VALID_HEX_KEY.slice(0, 12));
  });
});

describe('TokenStorageService key fingerprint', () => {
  const originalKey = tokenStorage.encryptionKey;

  afterEach(() => {
    tokenStorage.encryptionKey = originalKey;
  });

  test('is stable for the same key and differs for a different key', () => {
    tokenStorage.encryptionKey = VALID_HEX_KEY;
    const first = tokenStorage.getKeyFingerprint();
    expect(tokenStorage.getKeyFingerprint()).toBe(first);
    tokenStorage.encryptionKey = 'b'.repeat(64);
    expect(tokenStorage.getKeyFingerprint()).not.toBe(first);
  });

  test('treats hex casing as the same key', () => {
    tokenStorage.encryptionKey = 'AB'.repeat(32);
    const upper = tokenStorage.getKeyFingerprint();
    tokenStorage.encryptionKey = 'ab'.repeat(32);
    expect(tokenStorage.getKeyFingerprint()).toBe(upper);
  });

  test('is null before the key is initialized', () => {
    tokenStorage.encryptionKey = null;
    expect(tokenStorage.getKeyFingerprint()).toBeNull();
  });
});

describe('TokenStorageService.initializeEncryptionKey never keeps a key it cannot save', () => {
  const originalEnvKey = process.env.TOKEN_ENCRYPTION_KEY;
  const original = {
    encryptionKey: tokenStorage.encryptionKey,
    keySource: tokenStorage.keySource,
    keyFilePath: tokenStorage.keyFilePath
  };
  let dir;

  beforeEach(async () => {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    tokenStorage.encryptionKey = null;
    tokenStorage.keySource = null;
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ihub-master-key-'));
  });

  afterEach(async () => {
    if (originalEnvKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
    else process.env.TOKEN_ENCRYPTION_KEY = originalEnvKey;
    Object.assign(tokenStorage, original);
    await fs.rm(dir, { recursive: true, force: true });
  });

  test('creates and saves a key when there is none', async () => {
    tokenStorage.keyFilePath = path.join(dir, '.encryption-key');
    await tokenStorage.initializeEncryptionKey();
    expect(tokenStorage.keySource).toBe('generated');
    expect((await fs.readFile(tokenStorage.keyFilePath, 'utf8')).trim()).toBe(
      tokenStorage.encryptionKey
    );
  });

  test('throws when a new key cannot be saved, and keeps no key in memory', async () => {
    // A regular file where the contents directory should be: the save fails
    // (ENOTDIR/EEXIST) even for root, which ignores file modes.
    const blocker = path.join(dir, 'contents');
    await fs.writeFile(blocker, 'not a directory');
    tokenStorage.keyFilePath = path.join(blocker, '.encryption-key');
    await expect(tokenStorage.initializeEncryptionKey()).rejects.toThrow(
      /could not be saved .*TOKEN_ENCRYPTION_KEY/s
    );
    expect(tokenStorage.encryptionKey).toBeNull();
    expect(tokenStorage.keySource).toBeNull();
  });

  test('throws on an unusable key file instead of replacing it', async () => {
    tokenStorage.keyFilePath = path.join(dir, '.encryption-key');
    await fs.writeFile(tokenStorage.keyFilePath, 'not-a-key\n');
    await expect(tokenStorage.initializeEncryptionKey()).rejects.toThrow(
      /exists, but it is empty or not a 64-character hex string/
    );
    expect(tokenStorage.encryptionKey).toBeNull();
    expect(await fs.readFile(tokenStorage.keyFilePath, 'utf8')).toBe('not-a-key\n');
  });

  test('treats a key file with only whitespace as unusable, with or without create', async () => {
    tokenStorage.keyFilePath = path.join(dir, '.encryption-key');
    await fs.writeFile(tokenStorage.keyFilePath, '  \n');
    await expect(tokenStorage.initializeEncryptionKey({ create: false })).rejects.toThrow(
      /exists, but it is empty or not a 64-character hex string/
    );
    await expect(tokenStorage.initializeEncryptionKey()).rejects.toThrow(
      /exists, but it is empty or not a 64-character hex string.*Restore it/s
    );
    expect(await fs.readFile(tokenStorage.keyFilePath, 'utf8')).toBe('  \n');
  });

  test('the server start exits when the key cannot be saved', async () => {
    const blocker = path.join(dir, 'contents');
    await fs.writeFile(blocker, 'not a directory');
    tokenStorage.keyFilePath = path.join(blocker, '.encryption-key');
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    try {
      await initMasterKeyOrExit(tokenStorage);
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      exit.mockRestore();
    }
  });

  test('the server start goes on with a saved key', async () => {
    tokenStorage.keyFilePath = path.join(dir, '.encryption-key');
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    try {
      await initMasterKeyOrExit(tokenStorage);
      expect(exit).not.toHaveBeenCalled();
      expect(tokenStorage.keySource).toBe('generated');
    } finally {
      exit.mockRestore();
    }
  });
});
