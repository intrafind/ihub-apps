// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The host theme setting of the platform configuration (`utils/embedAuth.js`): what the browser
 * gets as `hostTheme` with `GET /api/configs/platform`, and the schema of `embedAuth.hostTheme`
 * and `embedAuth.hostThemeFonts`.
 *
 * Locked in here:
 * - absent means `follow` (no migration adds the key),
 * - the allowed origins are only those in force (switch on), so the browser falls back to its
 *   own origin otherwise,
 * - fonts are plain family names only.
 */

import { describe, it, expect } from '@jest/globals';
import {
  getHostThemeFonts,
  getHostThemeMode,
  hostThemeClientConfig,
  sanitizeHostThemeFonts
} from '../utils/embedAuth.js';
import { platformConfigSchema } from '../validators/platformConfigSchema.js';

const HOST = 'https://ifinder.example.com';

describe('hostThemeClientConfig', () => {
  it('follows by default, with no origins and no extra fonts, for an install without the block', () => {
    expect(hostThemeClientConfig({})).toEqual({
      follow: true,
      allowedOrigins: [],
      fontAllowlist: []
    });
    expect(hostThemeClientConfig(undefined).follow).toBe(true);
  });

  it('sends the allowed origins only while the switch is on', () => {
    expect(
      hostThemeClientConfig({ embedAuth: { enabled: true, allowedHostOrigins: [HOST] } })
        .allowedOrigins
    ).toEqual([HOST]);
    expect(
      hostThemeClientConfig({ embedAuth: { enabled: false, allowedHostOrigins: [HOST] } })
        .allowedOrigins
    ).toEqual([]);
  });

  it('says ignore only for ignore', () => {
    expect(getHostThemeMode({ embedAuth: { hostTheme: 'ignore' } })).toBe('ignore');
    expect(getHostThemeMode({ embedAuth: { hostTheme: 'something' } })).toBe('follow');
    expect(hostThemeClientConfig({ embedAuth: { hostTheme: 'ignore' } }).follow).toBe(false);
  });

  it('passes on valid font names only', () => {
    expect(
      getHostThemeFonts({ embedAuth: { hostThemeFonts: ['Open Sans', 'a;b', 42, 'Open Sans'] } })
    ).toEqual(['Open Sans']);
  });
});

describe('sanitizeHostThemeFonts', () => {
  it('trims and de-duplicates', () => {
    expect(sanitizeHostThemeFonts([' Roboto ', 'Roboto', 'Noto Sans'])).toEqual([
      'Roboto',
      'Noto Sans'
    ]);
  });

  it.each([["'Roboto'"], ['url(x)'], ['a{b}'], [''], [42]])('refuses %p', name => {
    expect(() => sanitizeHostThemeFonts([name])).toThrow(/hostThemeFonts\[0\]/);
  });
});

describe('platform schema: embedAuth.hostTheme', () => {
  const parse = embedAuth => platformConfigSchema.safeParse({ embedAuth });

  it('accepts follow, ignore and absent', () => {
    expect(parse({ hostTheme: 'follow' }).success).toBe(true);
    expect(parse({ hostTheme: 'ignore', hostThemeFonts: ['Open Sans'] }).success).toBe(true);
    expect(parse({ enabled: true }).success).toBe(true);
  });

  it('refuses another mode and a font with quotes', () => {
    expect(parse({ hostTheme: 'always' }).success).toBe(false);
    expect(parse({ hostThemeFonts: ['"Open Sans"'] }).success).toBe(false);
  });
});
