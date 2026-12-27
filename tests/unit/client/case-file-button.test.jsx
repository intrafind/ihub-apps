// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import CaseFileButton from '../../../client/src/features/admin/components/CaseFileButton';
import { fetchAdminCaseFile } from '../../../client/src/api/adminApi';
import { saveBlobAs } from '../../../client/src/utils/externalNavigation';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (_key, fallback) => fallback || _key, i18n: { language: 'en' } })
}));
jest.mock('../../../client/src/api/adminApi', () => ({ fetchAdminCaseFile: jest.fn() }));
jest.mock('../../../client/src/utils/externalNavigation', () => ({ saveBlobAs: jest.fn() }));

describe('CaseFileButton', () => {
  it('saves the file of the run', async () => {
    fetchAdminCaseFile.mockResolvedValue({ run: { id: 'chat-12345678' } });
    saveBlobAs.mockReturnValue(true);
    render(<CaseFileButton runId="chat-12345678" />);
    fireEvent.click(screen.getByRole('button', { name: 'Save case file' }));
    expect(await screen.findByRole('button', { name: 'Save case file' })).toBeEnabled();
    expect(saveBlobAs).toHaveBeenCalledWith(expect.any(Blob), 'ihub-case-12345678.json');
  });

  it('says when no record was kept, from the error as the admin API throws it', async () => {
    fetchAdminCaseFile.mockRejectedValue(
      Object.assign(new Error('404'), {
        code: 'ERR_BAD_REQUEST',
        response: { status: 404, data: { code: 'EVIDENCE_NOT_RECORDED' } }
      })
    );
    render(<CaseFileButton runId="run-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Save case file' }));
    expect(await screen.findByText('iHub kept no record of this run.')).toBeInTheDocument();
  });
});
