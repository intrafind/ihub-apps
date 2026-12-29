// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The declared size of a request (`checkContentLength`): the upload of a
 * switch-over has its own limit above the installation's, and nothing else has.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkContentLength } from '../middleware/setup.js';

const MB = 1024 * 1024;

/** The code a request is refused with, or `null`. */
function refusal({ path, megabytes, limit = 50, method = 'POST', type = 'multipart/form-data' }) {
  let error = null;
  checkContentLength(limit * MB)(
    {
      method,
      path,
      headers: {
        'content-type': `${type}; boundary=x`,
        'content-length': String(megabytes * MB)
      }
    },
    {},
    refused => {
      error = refused ?? null;
    }
  );
  return error?.code ?? null;
}

describe('the size of a switch-over upload', () => {
  const path = '/api/admin/switch-overs';

  it('may be larger than the installation accepts, up to its own limit', () => {
    assert.equal(refusal({ path, megabytes: 200 }), null);
    assert.equal(refusal({ path: `${path}/`, megabytes: 200 }), null);
    assert.equal(refusal({ path, megabytes: 202 }), 'PAYLOAD_TOO_LARGE');
  });

  it('does not lower a higher limit of the installation', () => {
    assert.equal(refusal({ path, megabytes: 300, limit: 400 }), null);
  });

  it('opens no other request', () => {
    for (const other of [
      { path, type: 'application/json' },
      { path, method: 'PUT' },
      { path: `${path}/swo_1/_import` },
      // The base path was taken off before; anything else in front is another route.
      { path: `/api/chat${path}` },
      { path: '/api/admin/apps' }
    ]) {
      assert.equal(
        refusal({ megabytes: 60, ...other }),
        'PAYLOAD_TOO_LARGE',
        JSON.stringify(other)
      );
    }
  });
});
