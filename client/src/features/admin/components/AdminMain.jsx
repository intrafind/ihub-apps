// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The id of the admin's `<main>`: the skip link's target and the admin pages' scroller. */
export const ADMIN_MAIN_ID = 'admin-main-content';

/**
 * The admin's `<main>` landmark. Every screen of the admin renders its content
 * in it — the pages, the loading screens, the access screen and "page not
 * found" — so the shell's "Skip to main content" link (which targets
 * {@link ADMIN_MAIN_ID} on admin routes) and the F6 region cycle always find
 * it. It is the admin's scrolling region.
 *
 * Kept in a file of its own, without the admin's other imports, so the
 * fallback shown while the admin's code loads can use it too.
 *
 * @param {Object} props
 * @param {string} [props.className] - Layout of the content; the landmark's own classes are added.
 * @param {React.Ref<HTMLElement>} [props.ref]
 * @param {React.ReactNode} props.children
 * @returns {JSX.Element}
 *
 * @example
 * <AdminMain className="flex items-center justify-center">
 *   <LoadingSpinner />
 * </AdminMain>
 */
// The admin's page background, moved unchanged from AdminLayout.
const ADMIN_MAIN_BACKGROUND = 'bg-gray-50 dark:bg-gray-950'; // palette-ok: no semantic token has gray-950

export default function AdminMain({ className = '', ref, children }) {
  return (
    <main
      ref={ref}
      id={ADMIN_MAIN_ID}
      data-f6-region="main"
      tabIndex={-1}
      className={`flex-1 min-h-0 overflow-y-auto ${ADMIN_MAIN_BACKGROUND} focus:outline-hidden ${className}`}
    >
      {children}
    </main>
  );
}
