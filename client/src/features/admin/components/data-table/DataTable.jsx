// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo, useState } from 'react';
import DataTableBody from './DataTableBody';
import DataTableHeader from './DataTableHeader';
import DataTablePagination from './DataTablePagination';
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_PAGE_SIZE_OPTIONS,
  normalizePagination,
  usePagedRows
} from './useTablePagination';
import { useSortedRows } from './useTableSort';
import AdminLoadError from '../AdminLoadError';
import { resolveListView } from '../../utils/listLoadState';

/**
 * Shared admin data table.
 *
 * @template Row
 * @param {Object} props
 * @param {Array} props.columns
 * @param {Array<Row>} props.data
 * @param {(row: Row) => string} props.getRowId
 * @param {{column: string, direction: 'asc'|'desc'}|null} [props.sort]  Controlled sort
 * @param {(next) => void} [props.onSortChange]
 * @param {{column: string, direction: 'asc'|'desc'}|null} [props.defaultSort]
 * @param {Array} [props.actions]
 * @param {number} [props.kebabThreshold]  Default 3
 * @param {(row: Row) => void} [props.onRowClick]
 * @param {(row: Row) => {expanded: boolean, content: ReactNode}|null} [props.getRowExpansion]
 * @param {(row: Row) => string} [props.rowClassName]
 * @param {boolean} [props.loading]
 * @param {number} [props.loadingRows]
 * @param {{icon?: string, title: string, description?: string, action?: ReactNode}} [props.empty]
 *   Shown when the list is empty, never while `error` is set (a failed load is not an empty list)
 * @param {string|null} [props.error]  The load error, shown above the table with Retry. With no
 *   rows only the error is shown; rows loaded before the failure stay visible below it.
 * @param {() => (void|Promise<void>)} [props.onRetry]  Re-runs the failed load
 * @param {string} [props.errorTitle]  Heading of the load error, e.g. "Error loading apps"
 * @param {'compact'|'normal'} [props.density]  Default 'normal'
 * @param {boolean} [props.stickyHeader]  Default true
 * @param {false|object} [props.pagination]  See useTablePagination.normalizePagination
 * @param {{id: string}|null} [props.revealRow]  A request to show the row with this id: with
 *   client paging the table turns to the page that holds it (in the current sort). A new object
 *   asks again; an id that is not in `data` changes nothing. The caller scrolls to the row.
 * @param {object} [props.labels]
 */
function DataTable({
  columns,
  data,
  getRowId,
  sort,
  onSortChange,
  defaultSort = null,
  actions,
  kebabThreshold = 4,
  onRowClick,
  getRowExpansion,
  rowClassName,
  loading = false,
  loadingRows,
  empty,
  error = null,
  onRetry,
  errorTitle,
  density = 'normal',
  stickyHeader = true,
  pagination,
  revealRow = null,
  labels
}) {
  const isControlledSort = sort !== undefined;
  const [internalSort, setInternalSort] = useState(defaultSort);
  const activeSort = isControlledSort ? sort : internalSort;

  const paginationConfig = useMemo(() => normalizePagination(pagination), [pagination]);
  const isServerPaged = paginationConfig?.mode === 'server';

  const sortedRows = useSortedRows(data || [], activeSort, columns);

  // Client paging state — uncontrolled
  const [internalPage, setInternalPage] = useState(1);
  const [internalPageSize, setInternalPageSize] = useState(
    paginationConfig?.pageSize ?? DEFAULT_PAGE_SIZE
  );

  // A new reveal request turns to the page that holds its row, during this render, so
  // the row is in the DOM when the caller's effect looks for it.
  const [revealedRequest, setRevealedRequest] = useState(null);
  if (revealRow !== revealedRequest) {
    setRevealedRequest(revealRow);
    if (revealRow && paginationConfig?.mode === 'client') {
      const index = sortedRows.findIndex(row => getRowId(row) === revealRow.id);
      if (index >= 0) setInternalPage(Math.floor(index / internalPageSize) + 1);
    }
  }

  const handleSortChange = next => {
    if (isControlledSort) onSortChange && onSortChange(next);
    else setInternalSort(next);
    if (paginationConfig?.mode === 'client') setInternalPage(1);
    if (paginationConfig?.mode === 'server' && paginationConfig.onPageChange) {
      paginationConfig.onPageChange(1);
    }
  };

  const currentPage = isServerPaged
    ? paginationConfig.page
    : sortedRows.length === 0
      ? 1
      : internalPage;
  const currentPageSize = isServerPaged ? paginationConfig.pageSize : internalPageSize;

  const pagedRows = usePagedRows(sortedRows, currentPage, currentPageSize);
  const visibleRows = isServerPaged ? sortedRows : paginationConfig ? pagedRows : sortedRows;

  const total = isServerPaged ? paginationConfig.total : sortedRows.length;

  const handlePageChange = next => {
    if (isServerPaged) paginationConfig.onPageChange(next);
    else setInternalPage(next);
  };
  const handlePageSizeChange = next => {
    if (isServerPaged) {
      // Only one callback, deliberately: a server-paged page usually keeps both
      // values in the URL, and two navigations in the same tick lose the first
      // (React Router's setSearchParams does not queue). Resetting to page 1 is
      // therefore the consumer's job, inside its own onPageSizeChange.
      paginationConfig.onPageSizeChange && paginationConfig.onPageSizeChange(next);
    } else {
      setInternalPageSize(next);
      setInternalPage(1);
    }
  };

  // Hide pagination footer in client mode when the data fits in the smallest page-size option
  const pageSizeOptions = paginationConfig?.pageSizeOptions ?? DEFAULT_PAGE_SIZE_OPTIONS;
  const showPaginationFooter =
    !!paginationConfig &&
    (isServerPaged || (sortedRows.length > Math.min(...pageSizeOptions) && !loading));

  const hasActions = Array.isArray(actions) && actions.length > 0;

  // One rule for every list (utils/listLoadState.js): a load error never renders as the empty state.
  const view = resolveListView({ loading, error, rowCount: sortedRows.length });
  const errorPanel = error ? (
    <AdminLoadError
      framed={false}
      title={errorTitle}
      message={error}
      onRetry={onRetry}
      className="mb-4"
    />
  ) : null;
  if (view === 'error') return errorPanel;

  return (
    <>
      {errorPanel}
      <div className="bg-white dark:bg-gray-900 rounded-lg shadow-xs border border-gray-200 dark:border-gray-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table
            className="min-w-full divide-y divide-gray-200 dark:divide-gray-700"
            aria-busy={loading || undefined}
          >
            <DataTableHeader
              columns={columns}
              sort={activeSort}
              onSortChange={handleSortChange}
              hasActions={hasActions}
              stickyHeader={stickyHeader}
            />
            <DataTableBody
              rows={visibleRows}
              columns={columns}
              actions={actions}
              hasActions={hasActions}
              kebabThreshold={kebabThreshold}
              onRowClick={onRowClick}
              getRowId={getRowId}
              getRowExpansion={getRowExpansion}
              rowClassName={rowClassName}
              density={density}
              loading={view === 'loading'}
              loadingRows={loadingRows}
              empty={empty}
            />
          </table>
        </div>
        {showPaginationFooter && (
          <DataTablePagination
            page={currentPage}
            pageSize={currentPageSize}
            pageSizeOptions={pageSizeOptions}
            total={total}
            onPageChange={handlePageChange}
            onPageSizeChange={handlePageSizeChange}
            cursorPaging={paginationConfig.cursorPaging}
            labels={labels}
          />
        )}
      </div>
    </>
  );
}

export default DataTable;
