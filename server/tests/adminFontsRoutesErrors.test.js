// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** `/api/admin/fonts`: what it returns, and its errors as problem documents. */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';
import { ServiceError } from '../utils/ServiceError.js';

const service = { list: jest.fn(), add: jest.fn(), remove: jest.fn() };
const adminAuth = jest.fn((req, res, next) => next());

jest.unstable_mockModule('../middleware/adminAuth.js', () => ({ adminAuth }));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));
jest.unstable_mockModule('../services/documents/fonts/ownFonts.js', () => ({
  MAX_FONT_BYTES: 100,
  listOwnFonts: (...args) => service.list(...args),
  addOwnFont: (...args) => service.add(...args),
  deleteOwnFont: (...args) => service.remove(...args)
}));

const { default: registerRoutes } = await import('../routes/admin/fonts.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
registerRoutes(app);
app.use(errorHandler);

const BASE = '/api/admin/fonts';
const FONT = { id: 'a'.repeat(32), family: 'Frutiger' };

function expectProblem(res, status, code) {
  expect(res.status).toBe(status);
  expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
  expect(res.body.code).toBe(code);
}

beforeEach(() => Object.values(service).forEach(fn => fn.mockReset()));

describe('font administration routes', () => {
  it('list, upload and delete, for admins only', async () => {
    adminAuth.mockClear();
    service.list.mockResolvedValue([FONT]);
    expect((await request(app).get(BASE)).body).toEqual({ items: [FONT] });

    service.add.mockResolvedValue(FONT);
    const created = await request(app).post(BASE).attach('file', Buffer.from('font'), 'a.ttf');
    expect(created.status).toBe(201);
    expect(created.headers.location).toBe(`${BASE}/${FONT.id}`);
    expect(service.add.mock.calls[0][0].toString()).toBe('font');

    expect((await request(app).delete(`${BASE}/${FONT.id}`)).status).toBe(204);
    expect(service.remove).toHaveBeenCalledWith(FONT.id);
    expect(adminAuth).toHaveBeenCalledTimes(3);
  });

  it('refuse an upload without a file, a file that is too large and another field', async () => {
    expectProblem(await request(app).post(BASE), 400, 'BAD_REQUEST');
    const large = await request(app).post(BASE).attach('file', Buffer.alloc(200), 'a.ttf');
    expectProblem(large, 413, 'PAYLOAD_TOO_LARGE');
    const other = await request(app).post(BASE).attach('font', Buffer.from('font'), 'a.ttf');
    expectProblem(other, 400, 'BAD_REQUEST');
    expect(service.add).not.toHaveBeenCalled();
  });

  it('keep the reason of a refusal, and never leak an unexpected error', async () => {
    service.add.mockRejectedValue(new ServiceError('CONFLICT', 'The font is already there.'));
    const twice = await request(app).post(BASE).attach('file', Buffer.from('font'), 'a.ttf');
    expectProblem(twice, 409, 'CONFLICT');
    expect(twice.body.detail).toBe('The font is already there.');

    service.list.mockRejectedValue(new Error('EACCES /secret/path'));
    const failed = await request(app).get(BASE);
    expectProblem(failed, 500, 'INTERNAL_ERROR');
    expect(JSON.stringify(failed.body)).not.toContain('secret');
  });
});
