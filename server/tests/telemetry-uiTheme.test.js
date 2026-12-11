// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * `ihub.ui.theme` (#4221): an observable gauge, always 1, with the closed
 * labels `ui.look` and `ui.theme_source`. No colour value, CSS or anything an
 * admin typed reaches a label.
 */
import { beforeEach, describe, expect, test } from '@jest/globals';
import {
  initializeMetrics,
  METRIC_LABEL_KEYS,
  registerUiThemeObserver,
  UI_LOOKS,
  UI_THEME_SOURCES,
  uiThemeLabels
} from '../telemetry/metrics.js';
import { uiThemeState } from '../telemetry/uiThemeObserver.js';
import { STOCK_THEME_VALUES } from '../../shared/theme/themeDefaults.js';

/** A fake meter that keeps the callbacks of the observable gauges. */
function fakeMeter() {
  const gauges = {};
  const instrument = () => ({ add: () => {}, record: () => {} });
  const meter = {
    createHistogram: instrument,
    createCounter: instrument,
    createUpDownCounter: instrument,
    createObservableGauge: name => ({
      addCallback: cb => {
        gauges[name] = cb;
      }
    })
  };
  initializeMetrics({ getMeter: () => meter });
  return gauges;
}

/** Runs a gauge callback and returns what it observed. */
function observe(callback) {
  const observed = [];
  callback({ observe: (value, labels) => observed.push([value, labels]) });
  return observed;
}

const stockTheme = () => ({
  ...STOCK_THEME_VALUES.light,
  darkMode: { ...STOCK_THEME_VALUES.dark }
});

let gauges;
beforeEach(() => {
  gauges = fakeMeter();
  registerUiThemeObserver(null);
});

describe('ihub.ui.theme labels', () => {
  test('both label keys are allowed metric labels', () => {
    expect(METRIC_LABEL_KEYS).toEqual(expect.arrayContaining(['ui.look', 'ui.theme_source']));
  });

  test('the gauge reports 1 with the look and the source', () => {
    registerUiThemeObserver(() => ({ look: 'intrafind', source: 'custom' }));
    expect(observe(gauges['ihub.ui.theme'])).toEqual([
      [1, { 'ui.look': 'intrafind', 'ui.theme_source': 'custom' }]
    ]);
  });

  test('values outside the closed sets become classic and default', () => {
    expect(uiThemeLabels({ look: '#2e843d', source: 'body { color: red }' })).toEqual({
      'ui.look': 'classic',
      'ui.theme_source': 'default'
    });
    expect(uiThemeLabels(null)).toEqual({ 'ui.look': 'classic', 'ui.theme_source': 'default' });
  });

  test.each(UI_LOOKS.flatMap(look => UI_THEME_SOURCES.map(source => [look, source])))(
    '%s / %s pass unchanged',
    (look, source) => {
      expect(uiThemeLabels({ look, source })).toEqual({
        'ui.look': look,
        'ui.theme_source': source
      });
    }
  );

  test('nothing is observed before a source is registered', () => {
    expect(observe(gauges['ihub.ui.theme'])).toEqual([]);
  });
});

describe('uiThemeState', () => {
  test('switch off: Classic, whatever theme.look says', () => {
    expect(uiThemeState({ theme: { look: 'intrafind' } }, {})).toEqual({
      look: 'classic',
      source: 'default'
    });
  });

  test('switch on: a missing theme.look means IntraFind', () => {
    expect(uiThemeState({ theme: stockTheme() }, { intrafindLook: true })).toEqual({
      look: 'intrafind',
      source: 'default'
    });
  });

  test('switch on: theme.look classic keeps Classic', () => {
    expect(
      uiThemeState({ theme: { ...stockTheme(), look: 'classic' } }, { intrafindLook: true }).look
    ).toBe('classic');
  });

  test('a changed colour or own CSS variables count as custom', () => {
    expect(uiThemeState({ theme: { ...stockTheme(), primaryColor: '#e30613' } }).source).toBe(
      'custom'
    );
    expect(
      uiThemeState({ theme: { ...stockTheme(), darkMode: { textColor: '#ffffff' } } }).source
    ).toBe('custom');
    expect(uiThemeState({ theme: { cssVariables: { '--brand': 'red' } } }).source).toBe('custom');
    expect(uiThemeState({ theme: { cssVariables: {} } }).source).toBe('default');
  });

  test('imported and synced themes are told apart', () => {
    const imported = { source: 'ifinder-file', tokens: { '--if-primary': '#0060a0' } };
    expect(uiThemeState({ theme: { imported } }).source).toBe('imported');
    expect(uiThemeState({ theme: { imported, primaryColor: '#e30613' } }).source).toBe('imported');
    expect(uiThemeState({ theme: { imported: { tokens: {} } } }).source).toBe('default');
    const synced = { ...imported, source: 'ifinder-sync' };
    expect(uiThemeState({ theme: { imported: synced } }).source).toBe('synced');
    expect(uiThemeState({ theme: { imported: synced, primaryColor: '#e30613' } }).source).toBe(
      'synced'
    );
    expect(uiThemeState({ theme: { imported: { ...synced, tokens: {} } } }).source).toBe('default');
  });

  test('no colour value reaches a label', () => {
    registerUiThemeObserver(() =>
      uiThemeState({ theme: { primaryColor: '#e30613', cssVariables: { '--x': '#123456' } } })
    );
    const [[, labels]] = observe(gauges['ihub.ui.theme']);
    expect(JSON.stringify(labels)).not.toMatch(/#|e30613|123456/);
    expect(Object.keys(labels).sort()).toEqual(['ui.look', 'ui.theme_source']);
  });
});
