// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The fonts of the company under Admin → Document templates: upload, list, delete. */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mockApi = { fetchFonts: jest.fn(), uploadFont: jest.fn(), deleteFont: jest.fn() };
const mockAnnounce = jest.fn();
jest.mock('../../../client/src/api/fontsAdminApi', () => ({
  fetchFonts: (...a) => mockApi.fetchFonts(...a),
  uploadFont: (...a) => mockApi.uploadFont(...a),
  deleteFont: (...a) => mockApi.deleteFont(...a)
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error.message
}));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  useAnnounce: () => mockAnnounce
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => {
  const { enT } = require('./helpers/i18nMock');
  const translation = { t: enT, i18n: { language: 'en' } };
  return { useTranslation: () => translation };
});

const CompanyFonts =
  require('../../../client/src/features/admin/components/document-templates/CompanyFonts').default;

const font = (id, family, style, isBold = false, isItalic = false) => ({
  id,
  family,
  style,
  postscriptName: `${family}-${style}`,
  isBold,
  isItalic
});
const FONTS = [
  font('1', 'Frutiger', 'Roman'),
  font('2', 'Frutiger', 'Bold', true),
  font('3', 'Meta', 'Regular')
];

beforeEach(() => {
  Object.values(mockApi).forEach(fn => fn.mockReset());
  mockAnnounce.mockReset();
  mockApi.fetchFonts.mockResolvedValue(FONTS);
});

it('lists the fonts by family and names the styles that are not there', async () => {
  render(<CompanyFonts />);
  const frutiger = (await screen.findByText('Frutiger')).closest('li');
  expect(within(frutiger).getByText('Frutiger-Bold')).toBeInTheDocument();
  expect(frutiger).toHaveTextContent('Not uploaded: italic, bold italic.');
  expect(screen.getByText('Meta').closest('li')).toHaveTextContent('bold, italic, bold italic');
});

it('uploads several files and says which one was refused', async () => {
  mockApi.fetchFonts.mockResolvedValue([]);
  mockApi.uploadFont
    .mockResolvedValueOnce(FONTS[0])
    .mockRejectedValueOnce(new Error('Not a font.'));
  render(<CompanyFonts />);
  expect(await screen.findByText(/No fonts yet/)).toBeInTheDocument();
  mockApi.fetchFonts.mockResolvedValue(FONTS.slice(0, 1));
  const files = ['a.ttf', 'b.otf'].map(name => new File(['x'], name));
  fireEvent.change(screen.getByLabelText('Upload fonts', { selector: 'input' }), {
    target: { files }
  });
  expect(await screen.findByText('b.otf: Not a font.')).toBeInTheDocument();
  expect(await screen.findByText('Frutiger')).toBeInTheDocument();
  expect(mockApi.uploadFont.mock.calls.map(([file]) => file.name)).toEqual(['a.ttf', 'b.otf']);
  expect(mockAnnounce).toHaveBeenCalledWith('1 font uploaded.');
});

it('deletes a font only after the question', async () => {
  render(<CompanyFonts />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Frutiger Bold' }));
  expect(mockApi.deleteFont).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(mockApi.deleteFont).toHaveBeenCalledWith('2'));
});
