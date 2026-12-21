// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Own sample texts of guardrail evaluation (#4433 slice 4).
 *
 * Pinned here: in the editor an admin pastes a text, selects a passage and
 * marks it, and the save sends offsets, kind and passage; a mark follows its
 * passage when the text changes and goes when the passage is gone; a refused
 * save lists the problems by text number; the upload dialog lists a file's
 * problems by line; a shipped set opens read-only with "Make a copy".
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AdminGuardrailEvalSetPage from '../../../client/src/features/admin/pages/AdminGuardrailEvalSetPage';
import EvalSetUploadDialog from '../../../client/src/features/admin/components/guardrails/EvalSetUploadDialog';
import {
  createEvalSet,
  duplicateEvalSet,
  fetchEvalSet,
  fetchEvalSetEntries,
  saveEvalSet,
  uploadEvalSet
} from '../../../client/src/api/guardrailEvalAdminApi';

jest.mock('react-i18next', () => {
  const interpolate = (text, values = {}) =>
    String(text).replace(/{{(\w+)}}/g, (_, name) => String(values[name] ?? ''));
  return {
    useTranslation: () => ({
      t: (key, fallback, values) =>
        typeof fallback === 'string'
          ? interpolate(fallback, values)
          : interpolate(fallback?.defaultValue || key, fallback),
      i18n: { language: 'en' }
    })
  };
});
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => () => {}
}));
jest.mock('../../../client/src/api/guardrailEvalAdminApi', () => ({
  createEvalSet: jest.fn(),
  duplicateEvalSet: jest.fn(),
  fetchEvalSet: jest.fn(),
  fetchEvalSetEntries: jest.fn(),
  saveEvalSet: jest.fn(),
  uploadEvalSet: jest.fn()
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error?.response?.data?.detail || error?.message || 'error'
}));

function renderEditor(setId) {
  return render(
    <MemoryRouter initialEntries={[`/admin/guardrails/evaluation/sets/${setId}`]}>
      <Routes>
        <Route
          path="/admin/guardrails/evaluation/sets/:setId"
          element={<AdminGuardrailEvalSetPage />}
        />
      </Routes>
    </MemoryRouter>
  );
}

function selectIn(area, start, end) {
  area.setSelectionRange(start, end);
  fireEvent.select(area);
}

beforeEach(() => jest.clearAllMocks());

describe('sample texts editor', () => {
  it('marks a selected passage and saves offsets, kind and passage', async () => {
    createEvalSet.mockResolvedValue({ id: 'set_new' });
    renderEditor('new');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Tickets' } });
    const area = screen.getByLabelText('Text 1');
    fireEvent.change(area, { target: { value: 'Mail from Anna Schmidt today.' } });
    // Spaces around the selection are left out of the mark.
    selectIn(area, 9, 23);
    fireEvent.change(screen.getByLabelText('What the passage is'), { target: { value: 'name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mark "Anna Schmidt"' }));
    expect(screen.getByTestId('eval-set-marks')).toHaveTextContent('Anna Schmidt');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });
    expect(createEvalSet).toHaveBeenCalledWith({
      name: 'Tickets',
      language: 'en',
      entries: [
        {
          text: 'Mail from Anna Schmidt today.',
          expect: [{ start: 10, end: 22, kind: 'name', value: 'Anna Schmidt' }]
        }
      ]
    });
  });

  it('moves a mark with its passage and drops it when the passage is gone', async () => {
    fetchEvalSet.mockResolvedValue({
      id: 'set_own',
      name: 'Own',
      language: 'de',
      shipped: false,
      contentHash: 'sha256:a',
      revision: 'rev-1'
    });
    fetchEvalSetEntries.mockResolvedValue([
      { id: 't1', text: 'Herr Li zahlt.', expect: [{ start: 5, end: 7, kind: 'name' }] }
    ]);
    saveEvalSet.mockRejectedValue({
      response: {
        status: 400,
        data: {
          detail: 'The sample texts have problems',
          details: { errors: [{ line: 1, path: 'text', code: 'missingText' }], errorCount: 1 }
        }
      }
    });
    renderEditor('set_own');
    const area = await screen.findByLabelText('Text 1');
    fireEvent.change(area, { target: { value: 'Heute zahlt Herr Li.' } });
    expect(screen.getByTestId('eval-set-marks')).toHaveTextContent('Li');
    fireEvent.change(area, { target: { value: 'Heute zahlt niemand.' } });
    expect(screen.queryByTestId('eval-set-marks')).not.toBeInTheDocument();
    expect(screen.getByText(/1 marked passage/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    expect(saveEvalSet).toHaveBeenCalledWith(
      'set_own',
      expect.objectContaining({
        entries: [{ id: 't1', text: 'Heute zahlt niemand.', expect: [] }]
      }),
      'rev-1'
    );
    expect(screen.getByTestId('eval-set-problems')).toHaveTextContent('Text 1 (text)');
  });

  it('opens shipped texts read-only with a copy button', async () => {
    fetchEvalSet.mockResolvedValue({
      id: 'shipped-de-mixed-v1',
      name: { en: 'German mixed' },
      language: 'de',
      shipped: true
    });
    renderEditor('shipped-de-mixed-v1');
    expect(await screen.findByRole('button', { name: 'Make a copy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(fetchEvalSetEntries).not.toHaveBeenCalled();
  });

  it('shows why a copy of shipped texts failed', async () => {
    fetchEvalSet.mockResolvedValue({
      id: 'shipped-de-mixed-v1',
      name: { en: 'German mixed' },
      language: 'de',
      shipped: true
    });
    duplicateEvalSet.mockRejectedValue({
      response: { status: 409, data: { detail: 'Too many own evaluation sets' } }
    });
    renderEditor('shipped-de-mixed-v1');
    const copy = await screen.findByRole('button', { name: 'Make a copy' });
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(screen.getByText('Too many own evaluation sets')).toBeInTheDocument();
  });

  it('keeps each mark on its own passage, and one when two meet', async () => {
    fetchEvalSet.mockResolvedValue({
      id: 'set_own',
      name: 'Own',
      language: 'de',
      shipped: false,
      contentHash: 'sha256:a',
      revision: 'rev-1'
    });
    fetchEvalSetEntries.mockResolvedValue([
      {
        id: 't1',
        text: 'Max Max',
        expect: [
          { start: 0, end: 3, kind: 'name' },
          { start: 4, end: 7, kind: 'name' }
        ]
      }
    ]);
    renderEditor('set_own');
    const area = await screen.findByLabelText('Text 1');
    // An insertion between the two keeps each mark on its own passage.
    fireEvent.change(area, { target: { value: 'Max oder Max' } });
    expect(within(screen.getByTestId('eval-set-marks')).getAllByRole('listitem')).toHaveLength(2);
    fireEvent.change(area, { target: { value: 'Max' } });
    expect(within(screen.getByTestId('eval-set-marks')).getAllByRole('listitem')).toHaveLength(1);
  });
});

describe('upload dialog', () => {
  it('lists the problems of a file by line', async () => {
    uploadEvalSet.mockRejectedValue({
      response: {
        status: 400,
        data: {
          detail: 'The sample texts have problems',
          details: {
            errors: [{ line: 3, path: 'expect[0].kind', code: 'unknownKind' }],
            errorCount: 1
          }
        }
      }
    });
    render(<EvalSetUploadDialog onClose={() => {}} onUploaded={() => {}} />);
    const file = new File(['{}'], 'tickets.csv', { type: 'text/csv' });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    expect(screen.getByLabelText('Name')).toHaveValue('tickets');
    expect(screen.getByLabelText('Format')).toHaveValue('csv');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    });
    await waitFor(() =>
      expect(screen.getByTestId('eval-set-problems')).toHaveTextContent(
        'Line 3 (expect[0].kind): unknownKind'
      )
    );
    expect(uploadEvalSet).toHaveBeenCalledWith({
      file,
      name: 'tickets',
      language: 'en',
      format: 'csv'
    });
  });
});
