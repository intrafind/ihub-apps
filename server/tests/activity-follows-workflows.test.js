// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Activity follows Workflows until an admin sets it: wherever workflows are on,
 * a run that waits for a person's answer shows in the sidebar's Activity count.
 * An admin's own choice for Activity wins either way.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isFeatureEnabled, resolveFeatures } from '../featureRegistry.js';

const activityOf = config => resolveFeatures(config).find(f => f.id === 'activity').enabled;

describe('Activity follows Workflows', () => {
  it('is off when nothing is set, as Workflows is', () => {
    assert.equal(isFeatureEnabled('activity', {}), false);
    assert.equal(activityOf({}), false);
  });

  it('is on when Workflows is on and Activity is not set', () => {
    assert.equal(isFeatureEnabled('activity', { workflows: true }), true);
    assert.equal(activityOf({ workflows: true }), true);
  });

  it('keeps an admin’s choice for Activity', () => {
    assert.equal(isFeatureEnabled('activity', { workflows: true, activity: false }), false);
    assert.equal(isFeatureEnabled('activity', { workflows: false, activity: true }), true);
    assert.equal(activityOf({ workflows: true, activity: false }), false);
  });

  it('leaves the other features at their own defaults', () => {
    assert.equal(isFeatureEnabled('subAgents', { workflows: true }), false);
    assert.equal(isFeatureEnabled('marketplace', {}), true);
  });
});
