// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Where a call came from survives the admin usage export and the request log
 * (#3781): `GET /api/admin/usage/export` carries `origin`, `agentId`, `taskId`
 * and `trigger` in its CSV columns and its JSON records, a record written
 * before these fields existed still exports (with the columns empty), and
 * `GET /api/admin/usage/calls` filters by origin.
 *
 * Native ESM, so `jest.unstable_mockModule` + dynamic imports. Run with
 * `NODE_OPTIONS=--experimental-vm-modules`.
 */
import { jest } from '@jest/globals';
import request from 'supertest';
import express from 'express';

// A fixed day in the past, asked for as a custom range: the result never
// depends on the time of day the test runs at (a range of `today` ends now, so
// records of today's first minutes would lie in the future just after midnight).
const DAY = '2026-01-15';
const RANGE = { range: 'custom', from: DAY, to: DAY };
const at = minute => `${DAY}T00:0${minute}:00.000Z`;

/** A record of a person's chat, of a scheduled run, and one written before the fields existed. */
const RECORDS = [
  {
    v: 2,
    ts: at(1),
    type: 'llm_call',
    surf: 'chat',
    st: 'ok',
    pt: 40,
    ct: 6,
    src: 'provider',
    uid: 'u1',
    app: 'desk',
    model: 'm1',
    tc: 0,
    orig: 'interactive'
  },
  {
    v: 2,
    ts: at(2),
    type: 'llm_call',
    surf: 'task',
    st: 'ok',
    pt: 60,
    ct: 6,
    src: 'provider',
    uid: 'u1',
    app: 'digest',
    model: 'm1',
    tc: 0,
    orig: 'scheduled',
    task: 'st-42',
    trg: 'manual'
  },
  {
    v: 2,
    ts: at(3),
    type: 'llm_call',
    surf: 'chat',
    st: 'ok',
    pt: 12,
    ct: 3,
    src: 'provider',
    uid: 'u2',
    app: 'desk',
    model: 'm1',
    tc: 0
  }
];

jest.unstable_mockModule('../middleware/adminAuth.js', () => ({
  adminAuth: (req, res, next) => next()
}));
jest.unstable_mockModule('../utils/logger.js', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
}));
jest.unstable_mockModule('../configCache.js', () => ({
  default: { getPlatform: () => ({}), refreshCacheEntry: async () => {} }
}));
const realEventLog = await import('../services/UsageEventLog.js');
jest.unstable_mockModule('../services/UsageEventLog.js', () => ({
  ...realEventLog,
  flushQueue: async () => {},
  readDayEvents: async day => (day === DAY ? RECORDS : [])
}));

const { default: registerAdminUsageRoutes } = await import('../routes/admin/usage.js');
const { default: errorHandler } = await import('../middleware/errorHandler.js');

const app = express();
app.use(express.json());
registerAdminUsageRoutes(app);
app.use(errorHandler);

/** The CSV as one object per row, by column name. */
function parseCsv(text) {
  const [header, ...rows] = text.trim().split('\n');
  const columns = header.split(',');
  return {
    columns,
    rows: rows.map(row => Object.fromEntries(row.split(',').map((v, i) => [columns[i], v])))
  };
}

describe('the usage export carries where a call came from', () => {
  it('CSV: one column per field, after the columns of before; empty for an old record', async () => {
    const res = await request(app)
      .get('/api/admin/usage/export')
      .query({ ...RANGE, format: 'csv' })
      .expect(200);
    const { columns, rows } = parseCsv(res.text);
    expect(columns.slice(0, 3)).toEqual(['timestamp', 'type', 'surface']);
    expect(columns.slice(-8)).toEqual([
      'rating',
      'origin',
      'agentId',
      'taskId',
      'trigger',
      'backupModel',
      'runEnd',
      'failureCategory'
    ]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ origin: 'interactive', taskId: '', trigger: '' });
    expect(rows[1]).toMatchObject({
      surface: 'task',
      origin: 'scheduled',
      agentId: '',
      taskId: 'st-42',
      trigger: 'manual'
    });
    // Written before the fields existed: still exported, with its own values.
    expect(rows[2]).toMatchObject({ userId: 'u2', promptTokens: '12', origin: '', taskId: '' });
  });

  it('JSON: the records as stored, with the fields', async () => {
    const res = await request(app)
      .get('/api/admin/usage/export')
      .query({ ...RANGE, format: 'json' })
      .expect(200);
    const body = JSON.parse(res.text);
    expect(body.events.map(e => e.orig)).toEqual(['interactive', 'scheduled', undefined]);
    expect(body.events[1]).toMatchObject({ task: 'st-42', trg: 'manual' });
  });
});

describe('the request log filters by origin', () => {
  it('lists the calls of one origin, with their fields', async () => {
    const res = await request(app)
      .get('/api/admin/usage/calls')
      .query({ ...RANGE, origin: 'scheduled' })
      .expect(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ orig: 'scheduled', task: 'st-42', trg: 'manual' });
    const all = await request(app).get('/api/admin/usage/calls').query(RANGE);
    expect(all.body.items).toHaveLength(3);
  });

  it('refuses an origin it does not know with BAD_REQUEST', async () => {
    const res = await request(app)
      .get('/api/admin/usage/calls')
      .query({ ...RANGE, origin: 'robot' })
      .expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(res.body.detail).toContain('Unknown origin: robot');
  });
});
