// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** Buttons of which one is chosen. */
function Choice({ options, value, label, onChange }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex shrink-0 divide-x divide-line-control overflow-hidden rounded-control border border-line-control"
    >
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`min-h-9 px-3 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${
            option.value === value
              ? 'bg-subtle-strong font-semibold text-fg'
              : 'text-fg-muted hover:bg-subtle'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export default Choice;
