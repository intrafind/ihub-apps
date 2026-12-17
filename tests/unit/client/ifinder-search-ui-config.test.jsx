// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import {
  parseSearchUiConfigJson,
  parseSearchUiConfigOverrides
} from '../../../shared/ifinderSearchUiConfig.js';
import { validateIFinderValues } from '../../../client/src/features/admin/components/integrations/editors/iFinderEditorModel';

describe('parseSearchUiConfigOverrides', () => {
  test('reads key=value lines, a JSON value keeping its type', () => {
    expect(
      parseSearchUiConfigOverrides([
        'defaultI18nPath=https://ifinder.example.com/i18n/',
        ' ajax.timeout = 30000 ',
        'feature.on=false',
        'label="42"',
        'list=["a","b"]',
        'empty=',
        'text=a=b'
      ])
    ).toEqual({
      config: {
        defaultI18nPath: 'https://ifinder.example.com/i18n/',
        'ajax.timeout': 30000,
        'feature.on': false,
        label: '42',
        list: ['a', 'b'],
        empty: '',
        text: 'a=b'
      },
      invalid: []
    });
  });

  test('lets a later line win and skips blank lines', () => {
    expect(parseSearchUiConfigOverrides(['a=1', '', '  ', 'a=2']).config).toEqual({ a: 2 });
  });

  test('reports lines that are not key=value, and keys that reach a prototype', () => {
    expect(
      parseSearchUiConfigOverrides([
        'no equals sign',
        '=value',
        'with space=1',
        '__proto__.x=1',
        'a.constructor=1',
        'a..b=1'
      ])
    ).toEqual({
      config: {},
      invalid: [
        'no equals sign',
        '=value',
        'with space=1',
        '__proto__.x=1',
        'a.constructor=1',
        'a..b=1'
      ]
    });
  });

  test('takes anything but a list as no overrides', () => {
    expect(parseSearchUiConfigOverrides(undefined)).toEqual({ config: {}, invalid: [] });
    expect(parseSearchUiConfigOverrides('a=1')).toEqual({ config: {}, invalid: [] });
  });
});

describe('validateIFinderValues: web UI settings', () => {
  const base = { baseUrl: 'https://ifinder.example.com', searchUiEnabled: true };

  test('rejects a line that is not key=value, naming it', () => {
    expect(
      validateIFinderValues(
        { ...base, searchUiConfigOverrides: ['a=1', 'defaultI18nPath https://x/'] },
        { issuer: '' }
      )
    ).toMatchObject({
      key: 'searchUiConfigOverrides',
      messageKey: 'admin.integrations.editors.ifinder.searchUiConfigOverridesInvalid',
      params: { line: 'defaultI18nPath https://x/' }
    });
  });

  test('accepts valid lines, and ignores them while the search page is off', () => {
    expect(
      validateIFinderValues({ ...base, searchUiConfigOverrides: ['a=1'] }, { issuer: '' })
    ).toBeNull();
    expect(
      validateIFinderValues(
        { ...base, searchUiEnabled: false, searchUiConfigOverrides: ['bad'] },
        { issuer: '' }
      )
    ).toBeNull();
  });
});

describe('parseSearchUiConfigJson', () => {
  test('takes one JSON object as the complete configuration', () => {
    expect(parseSearchUiConfigJson('{"searchbar":{"tabbar":{"items":[]}}}')).toEqual({
      config: { searchbar: { tabbar: { items: [] } } },
      error: null
    });
  });

  test('takes empty text as none', () => {
    expect(parseSearchUiConfigJson('  ')).toEqual({ config: null, error: null });
    expect(parseSearchUiConfigJson(undefined)).toEqual({ config: null, error: null });
  });

  test('names the problem with text that is not a JSON object', () => {
    expect(parseSearchUiConfigJson('{ broken').error).toEqual(expect.any(String));
    expect(parseSearchUiConfigJson('[]')).toEqual({ config: null, error: 'not a JSON object' });
    expect(parseSearchUiConfigJson('null')).toEqual({ config: null, error: 'not a JSON object' });
  });
});

describe('validateIFinderValues: complete web UI configuration', () => {
  const base = { baseUrl: 'https://ifinder.example.com', searchUiEnabled: true };

  test('rejects text that is not a JSON object', () => {
    expect(
      validateIFinderValues({ ...base, searchUiConfig: '{ "a": }' }, { issuer: '' })
    ).toMatchObject({
      key: 'searchUiConfig',
      messageKey: 'admin.integrations.editors.ifinder.searchUiConfigInvalid'
    });
  });

  test('accepts a JSON object or nothing, and ignores it while the search page is off', () => {
    expect(
      validateIFinderValues({ ...base, searchUiConfig: '{"a":1}' }, { issuer: '' })
    ).toBeNull();
    expect(validateIFinderValues({ ...base, searchUiConfig: '' }, { issuer: '' })).toBeNull();
    expect(
      validateIFinderValues(
        { ...base, searchUiEnabled: false, searchUiConfig: 'nope' },
        { issuer: '' }
      )
    ).toBeNull();
  });
});
