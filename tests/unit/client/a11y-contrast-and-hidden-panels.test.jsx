// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import fs from 'fs';
import path from 'path';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { contrastRatio, mixOklab } from '../../../shared/theme/contrast.js';
import WorkspacePane from '../../../client/src/features/workspace/components/WorkspacePane';
import WorkspaceLayout from '../../../client/src/features/workspace/components/WorkspaceLayout';
import WorkspaceLayoutContext from '../../../client/src/features/workspace/contexts/WorkspaceLayoutContext';
import AdminSidebar from '../../../client/src/features/admin/components/AdminSidebar';
import AreaPanel from '../../../client/src/shared/components/shell/AreaPanel';

/**
 * Accessibility fixes of #4218 that live in tokens and markup:
 * - the placeholder colours (`--if-fg-placeholder`, `--if-fg-subtle`) reach 4.5:1 and the control
 *   border (`--if-border-control`) 3:1, in light and dark mode;
 * - no text is set below 12px with `text-[9px]`…`text-[11px]`;
 * - panels that are hidden or off-screen are `inert`, visible ones are not.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key, fallback) => fallback || _key, i18n: { language: 'en' } })
}));

const mockSidebar = {
  isCollapsed: false,
  isMobileOpen: false,
  expandedSections: new Set(),
  toggle: jest.fn(),
  toggleSection: jest.fn(),
  expandSection: jest.fn(),
  closeMobile: jest.fn()
};
jest.mock('../../../client/src/features/admin/contexts/SidebarContext', () => ({
  useSidebar: () => mockSidebar
}));
jest.mock('../../../client/src/shared/contexts/PlatformConfigContext', () => ({
  usePlatformConfig: () => ({ platformConfig: { featuresMap: {} } })
}));
jest.mock('../../../client/src/shared/contexts/UIConfigContext', () => ({
  useUIConfig: () => ({ uiConfig: {} })
}));
jest.mock('../../../client/src/shared/contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'admin', permissions: { adminAccess: true } } })
}));
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => ({
  __esModule: true,
  default: () => ({ isEnabled: () => true })
}));
jest.mock('../../../client/src/features/admin/hooks/useIntegrationRequestCount', () => ({
  __esModule: true,
  default: () => 0
}));
jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  __esModule: true,
  buildAssetUrl: p => p,
  buildApiUrl: p => p,
  buildPath: p => p
}));
jest.mock('../../../client/src/shared/components/BrandTitle', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/components/IHubLogo', () => ({
  __esModule: true,
  default: () => null
}));

const repoRoot = path.resolve(__dirname, '../../..');
const read = file => fs.readFileSync(path.join(repoRoot, file), 'utf8');

/** OKLCH (as in `oklch(55.1% 0.027 264.364)`) to sRGB 0–255, clipped to the gamut. */
function oklchToRgb(text) {
  const [, l, c, h] = /oklch\(([\d.]+)%\s+([\d.]+)\s+([\d.]+)\)/.exec(text).map(Number);
  const L = l / 100;
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l3 = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3
  ];
  const [r, g, bl] = linear.map(x => {
    const v = Math.min(1, Math.max(0, x));
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  });
  return { r, g, b: bl, a: 1 };
}

describe('contrast tokens', () => {
  const tokens = read('client/src/styles/tokens.css');
  const block = selector => {
    const start = tokens.indexOf(`${selector} {`);
    return tokens.slice(start, tokens.indexOf('\n}', start));
  };
  // The Classic rule opens with `:root,\n:where([data-look='classic']) {`.
  const rootBlock = block(":where([data-look='classic'])");
  const darkBlock = block("[data-theme='dark']");
  const gray = step =>
    oklchToRgb(new RegExp(`--if-gray-${step}: (oklch\\([^)]*\\))`).exec(rootBlock)[1]);
  /**
   * The Classic colour a token resolves to in a block: a gray step (`var(--if-gray-500)` or
   * `var(--ih-border-control, var(--if-gray-500))`) or an oklab mix of two steps
   * (`color-mix(in oklab, var(--if-gray-400) 65%, var(--if-gray-300))`).
   */
  const colorOf = (blockText, token) => {
    const decl = new RegExp(`--if-${token}:([^;]*);`).exec(blockText)[1].replace(/\s+/g, ' ');
    const mix = /color-mix\(in oklab, var\(--if-gray-(\d+)\) (\d+)%, var\(--if-gray-(\d+)\)\)/.exec(
      decl
    );
    if (mix) return mixOklab(gray(mix[1]), gray(mix[3]), Number(mix[2]) / 100);
    return gray(/var\(--if-gray-(\d+)\)/.exec(decl)[1]);
  };

  const white = { r: 255, g: 255, b: 255, a: 1 };

  it.each(['fg-placeholder', 'fg-subtle'])(
    '%s reaches 4.5:1 on white, gray-50 and the dark composer (gray-800)',
    token => {
      const light = colorOf(rootBlock, token);
      const dark = colorOf(darkBlock, token);
      expect(contrastRatio(light, white)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light, gray(50))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark, gray(800))).toBeGreaterThanOrEqual(4.5);
    }
  );

  it('dark placeholders stay clearly dimmer than the text in a dark field', () => {
    // gray-300 placeholders on a gray-700 field read like typed gray-100 text.
    const placeholder = colorOf(darkBlock, 'fg-placeholder');
    expect(contrastRatio(placeholder, gray(700))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(gray(100), placeholder)).toBeGreaterThanOrEqual(1.8);
  });

  it('control borders reach 3:1 on white and on gray-800', () => {
    const light = colorOf(rootBlock, 'border-control');
    const dark = colorOf(darkBlock, 'border-control');
    expect(contrastRatio(light, white)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(dark, gray(800))).toBeGreaterThanOrEqual(3);
  });

  it('the base placeholder rule reads the token', () => {
    const css = read('client/tailwind.css');
    expect(css).toMatch(/textarea::placeholder \{\s*color: var\(--if-fg-placeholder\);/);
  });

  it('the composer border is the control border token', () => {
    const source = read('client/src/features/chat/components/ChatInput.jsx');
    expect(source).toContain("'border-line-control focus-within:ring-focus");
  });
});

describe('text sizes', () => {
  /** Pixels of a CSS length in px, rem or em (1rem = 1em = 16px). */
  const toPixels = (value, unit) => Number(value) * (unit === 'px' ? 1 : 16);

  /**
   * Text sizes below 12px in one source: arbitrary Tailwind sizes
   * (`text-[11px]`, `text-[0.7rem]`, `text-[.625rem]`) and `font-size`
   * declarations in stylesheets, `<style>` blocks and inline styles.
   */
  function smallSizes(text) {
    const found = [];
    for (const match of text.matchAll(/text-\[(\d*\.?\d+)(px|rem|em)\]/g)) {
      if (toPixels(match[1], match[2]) < 12) found.push(match[0]);
    }
    for (const match of text.matchAll(/font-size:\s*(\d*\.?\d+)(px|rem|em)\b/g)) {
      if (toPixels(match[1], match[2]) < 12) found.push(match[0]);
    }
    return found;
  }

  it('recognises every way of writing a size below 12px', () => {
    expect(
      smallSizes('text-[11px] text-[11.5px] text-[0.7rem] text-[.625rem] text-[0.6875em]')
    ).toHaveLength(5);
    expect(smallSizes('p { font-size: 11px } a { font-size: .65rem }')).toHaveLength(2);
    expect(
      smallSizes('text-xs text-[12px] text-[0.75rem] text-[0.8125rem] font-size: 13px')
    ).toEqual([]);
  });

  it('no client source or stylesheet sets text below 12px', () => {
    const offenders = [];
    const walk = dir => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!['node_modules', 'dist'].includes(entry.name)) walk(full);
        } else if (/\.(jsx?|tsx?|css|html)$/.test(entry.name)) {
          for (const size of smallSizes(fs.readFileSync(full, 'utf8'))) {
            offenders.push(`${path.relative(repoRoot, full)}: ${size}`);
          }
        }
      }
    };
    for (const root of ['client/src', 'client/office', 'client/extension', 'client/nextcloud']) {
      walk(path.join(repoRoot, root));
    }
    expect(offenders).toEqual([]);
  });
});

describe('hidden panels are inert', () => {
  const paneProps = {
    title: 'Report',
    width: 480,
    containerWidth: 1200,
    onResize: () => {},
    onResizeEnd: () => {},
    onResetWidth: () => {},
    announcement: ''
  };

  it('a hidden workspace sheet is inert, a shown one is not', () => {
    const { rerender } = render(
      <WorkspacePane {...paneProps} presentation="sheet" hidden>
        <button type="button">Inside</button>
      </WorkspacePane>
    );
    expect(screen.getByTestId('workspace-pane')).toHaveAttribute('inert');

    rerender(
      <WorkspacePane {...paneProps} presentation="sheet" hidden={false}>
        <button type="button">Inside</button>
      </WorkspacePane>
    );
    expect(screen.getByTestId('workspace-pane')).not.toHaveAttribute('inert');
  });

  it('the chat column is inert while the pane is full screen, not while docked', () => {
    const renderLayout = full =>
      render(
        <WorkspaceLayoutContext.Provider
          value={{ pane: <div />, split: true, full, setContainerWidth: () => {} }}
        >
          <WorkspaceLayout>
            <p>Chat</p>
          </WorkspaceLayout>
        </WorkspaceLayoutContext.Provider>
      );
    const { unmount } = renderLayout(true);
    expect(screen.getByTestId('workspace-chat-column')).toHaveAttribute('inert');
    unmount();
    renderLayout(false);
    expect(screen.getByTestId('workspace-chat-column')).not.toHaveAttribute('inert');
  });

  it('a hidden area panel of the shell is inert, a shown one is not', () => {
    const { unmount } = render(
      <MemoryRouter>
        <AreaPanel
          id="panel"
          title="Administration"
          mode="docked"
          visible={false}
          onHide={() => {}}
        >
          <AdminSidebar />
        </AreaPanel>
      </MemoryRouter>
    );
    const hidden = document.getElementById('panel');
    expect(hidden).toHaveAttribute('inert');
    expect(hidden).toHaveAttribute('hidden');
    unmount();

    render(
      <MemoryRouter>
        <AreaPanel id="panel" title="Administration" mode="docked" visible onHide={() => {}}>
          <AdminSidebar />
        </AreaPanel>
      </MemoryRouter>
    );
    const shown = document.getElementById('panel');
    expect(shown).not.toHaveAttribute('inert');
    expect(screen.getByRole('navigation', { name: 'Admin navigation' })).toBeInTheDocument();
  });
});
