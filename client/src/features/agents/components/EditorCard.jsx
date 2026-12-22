// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * One group of settings of the agent form, as a card with its heading.
 *
 * @param {Object} props
 * @param {string} props.id - Id of the heading, which names the section.
 * @param {string} props.title
 * @param {string} [props.hint]
 * @param {string} [props.testId]
 * @param {React.ReactNode} props.children
 */
export default function EditorCard({ id, title, hint, testId, children }) {
  return (
    <section
      aria-labelledby={id}
      data-testid={testId}
      className="space-y-5 rounded-xl border border-line bg-surface p-4 sm:p-5"
    >
      <div>
        <h2 id={id} className="text-base font-semibold text-fg">
          {title}
        </h2>
        {hint && <p className="mt-0.5 text-xs text-fg-tertiary">{hint}</p>}
      </div>
      {children}
    </section>
  );
}
