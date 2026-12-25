// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import CaseFileDialog from '../../../client/src/features/chat/components/CaseFileDialog';
import { fetchCaseFile } from '../../../client/src/api/endpoints/runs';
import { saveBlobAs } from '../../../client/src/utils/externalNavigation';

/** "Save for support": nothing with texts leaves before the person has seen and confirmed it. */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key, fallback) => fallback || _key, i18n: { language: 'en' } })
}));
jest.mock('../../../client/src/api/endpoints/runs', () => ({ fetchCaseFile: jest.fn() }));
jest.mock('../../../client/src/utils/externalNavigation', () => ({ saveBlobAs: jest.fn() }));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const fileOf = content => ({ format: 'ihub-case-file', content, run: { id: 'chat-abcdefgh-1' } });
const save = () => screen.getByRole('button', { name: 'Save file' });

beforeEach(() => {
  fetchCaseFile.mockReset().mockImplementation(async (_runId, content) => fileOf(content));
  saveBlobAs.mockReset().mockReturnValue(true);
});

describe('CaseFileDialog', () => {
  it('starts without texts, shows the file and saves it', async () => {
    const onClose = jest.fn();
    render(<CaseFileDialog runId="run-1" onClose={onClose} />);
    expect(await screen.findByTestId('case-file-preview')).toHaveTextContent('"content": "none"');
    expect(fetchCaseFile).toHaveBeenCalledWith('run-1', 'none');
    fireEvent.click(save());
    expect(saveBlobAs).toHaveBeenCalledWith(expect.any(Blob), 'ihub-case-cdefgh-1.json');
    expect(onClose).toHaveBeenCalled();
  });

  it('saves a file with texts only after the person confirmed having read it', async () => {
    render(<CaseFileDialog runId="run-1" onClose={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: 'With texts' }));
    await waitFor(() =>
      expect(screen.getByTestId('case-file-preview')).toHaveTextContent('"content": "masked"')
    );
    expect(save()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(save()).toBeEnabled();
    // Another choice is another file: it is read again.
    fireEvent.click(screen.getByRole('radio', { name: 'Without texts' }));
    fireEvent.click(screen.getByRole('radio', { name: 'With texts' }));
    await screen.findByTestId('case-file-preview');
    expect(save()).toBeDisabled();
  });

  it('does not show an earlier file while the next one is made', async () => {
    render(<CaseFileDialog runId="run-1" onClose={() => {}} />);
    fireEvent.click(screen.getByRole('radio', { name: 'With texts' }));
    await screen.findByRole('checkbox');
    fetchCaseFile.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('radio', { name: 'Without texts' }));
    fireEvent.click(screen.getByRole('radio', { name: 'With texts' }));
    expect(screen.queryByTestId('case-file-preview')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it('says when no record was kept', async () => {
    fetchCaseFile.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'EVIDENCE_NOT_RECORDED' })
    );
    render(<CaseFileDialog runId="run-1" onClose={() => {}} />);
    expect(await screen.findByText(/iHub kept no record/)).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });
});
