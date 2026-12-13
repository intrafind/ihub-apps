// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The axe builder every end-to-end scan uses: `@axe-core/playwright` with a
 * guard against a Firefox crash.
 *
 * Firefox crashes the page's process when an ARIA element-reflection property
 * (`ariaLabelledByElements`, `ariaDescribedByElements`, …) is read from two
 * JavaScript worlds: axe reads it in the page, and Playwright's `getByRole`
 * with a `name` reads it again in its own world
 * (https://bugzilla.mozilla.org/show_bug.cgi?id=2090055). After the first scan
 * of a page with `aria-labelledby`, the next `getByRole(…, { name })` then
 * fails with "Page crashed".
 *
 * Before each scan, the guard removes those properties from the page's own
 * prototypes. axe then reads the `aria-*` attributes, which give the same
 * references for every element of the app (none sets the properties from
 * script). Playwright's world sees the native properties regardless, and the
 * app never reads them. Remove the guard once Playwright's Firefox has the fix.
 */

import BaseAxeBuilder from '@axe-core/playwright';

/** Removes the ARIA element-reflection properties in every frame of the page. */
async function hideAriaElementReflection(page) {
  await Promise.all(
    page.frames().map(frame =>
      frame
        .evaluate(() => {
          for (const proto of [Element.prototype, globalThis.ElementInternals?.prototype]) {
            if (!proto) continue;
            for (const key of Object.getOwnPropertyNames(proto)) {
              if (/^aria\w*Elements?$/.test(key)) delete proto[key];
            }
          }
        })
        // A frame that is detaching or cross-origin is not scanned either.
        .catch(() => {})
    )
  );
}

export default class AxeBuilder extends BaseAxeBuilder {
  async analyze() {
    await hideAriaElementReflection(this.page);
    return super.analyze();
  }
}
