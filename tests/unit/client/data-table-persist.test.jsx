// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A DataTable with a `persistKey` keeps its paging when the admin leaves the
 * list and comes back (#4170): the page size in localStorage, the page in
 * sessionStorage for the URL query it was shown with.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) })
}));

import DataTable from '../../../client/src/features/admin/components/data-table/DataTable';
import {
  pageSizeStorageKey,
  pageStorageKey
} from '../../../client/src/features/admin/components/data-table/tablePersistence';

const columns = [{ key: 'name', header: 'Name', render: row => row.name }];
const rows = count => Array.from({ length: count }, (_, i) => ({ id: `r${i}`, name: `Row ${i}` }));

function renderTable(props = {}) {
  return render(
    <DataTable
      columns={columns}
      data={rows(60)}
      getRowId={row => row.id}
      persistKey="test.list"
      {...props}
    />
  );
}

const pageSizeSelect = () => screen.getByRole('combobox');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/admin/users');
});

describe('DataTable page size with persistKey', () => {
  it('keeps the chosen page size when the table is shown again', () => {
    const first = renderTable();
    expect(screen.getByText('Showing 1–25 of 60')).toBeInTheDocument();

    fireEvent.change(pageSizeSelect(), { target: { value: '50' } });
    expect(screen.getByText('Showing 1–50 of 60')).toBeInTheDocument();
    expect(localStorage.getItem(pageSizeStorageKey('test.list'))).toBe('50');
    first.unmount();

    renderTable();
    expect(pageSizeSelect()).toHaveValue('50');
    expect(screen.getByText('Showing 1–50 of 60')).toBeInTheDocument();
  });

  it('ignores a saved size that is not one of the options', () => {
    localStorage.setItem(pageSizeStorageKey('test.list'), '7');
    renderTable();
    expect(pageSizeSelect()).toHaveValue('25');
  });

  it('keeps nothing without a persistKey', () => {
    const first = renderTable({ persistKey: undefined });
    fireEvent.change(pageSizeSelect(), { target: { value: '50' } });
    expect(localStorage.length).toBe(0);
    first.unmount();

    renderTable({ persistKey: undefined });
    expect(pageSizeSelect()).toHaveValue('25');
  });
});

describe('DataTable page with persistKey', () => {
  it('comes back to the same page for the same URL query', () => {
    window.history.replaceState(null, '', '/admin/users?group=users');
    const first = renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Showing 26–50 of 60')).toBeInTheDocument();
    first.unmount();

    renderTable();
    expect(screen.getByText('Showing 26–50 of 60')).toBeInTheDocument();
  });

  it('starts on page 1 when the URL query changed', () => {
    window.history.replaceState(null, '', '/admin/users?group=users');
    const first = renderTable();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    first.unmount();

    window.history.replaceState(null, '', '/admin/users?group=admins');
    renderTable();
    expect(screen.getByText('Showing 1–25 of 60')).toBeInTheDocument();
  });

  it('shows the last page when the saved page is past the end', () => {
    sessionStorage.setItem(pageStorageKey('test.list'), JSON.stringify({ page: 9, search: '' }));
    renderTable({ data: rows(30) });
    expect(screen.getByText('Showing 26–30 of 30')).toBeInTheDocument();
    expect(screen.getByText('Row 29')).toBeInTheDocument();
  });

  it('does not overwrite the saved page while the list is still loading', () => {
    sessionStorage.setItem(pageStorageKey('test.list'), JSON.stringify({ page: 2, search: '' }));
    const { rerender } = renderTable({ data: [], loading: true });
    expect(JSON.parse(sessionStorage.getItem(pageStorageKey('test.list'))).page).toBe(2);

    rerender(
      <DataTable
        columns={columns}
        data={rows(60)}
        getRowId={row => row.id}
        persistKey="test.list"
      />
    );
    expect(screen.getByText('Showing 26–50 of 60')).toBeInTheDocument();
  });
});
