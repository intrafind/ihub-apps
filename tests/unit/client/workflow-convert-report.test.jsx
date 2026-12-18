// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
/**
 * The report of a converted legacy workflow, above the step editor: the nodes
 * that need the admin first and open, the rest folded away; each note in the
 * page's language by its code, with the server's English as the fallback.
 */
import '@testing-library/jest-dom';
import { render, screen, within } from '@testing-library/react';

const GERMAN = {
  'admin.workflows.convertNotes.toolAction': 'Rief das Werkzeug „{{tool}}“ auf.'
};
const t = (key, fallback, options) => {
  const template = GERMAN[key] ?? (typeof fallback === 'string' ? fallback : key);
  const vars = (typeof fallback === 'object' ? fallback : options) || {};
  return template.replace(/\{\{(\w+)\}\}/g, (match, name) =>
    name in vars ? String(vars[name]) : match
  );
};
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t, i18n: { language: 'de' } })
}));

import ConvertReport from '../../../client/src/features/workflows/editor/ConvertReport';

const REPORT = [
  { nodeId: 'start', type: 'start', step: 'start', outcome: 'converted', notes: [] },
  {
    nodeId: 'draw',
    type: 'tool',
    step: 'draw',
    outcome: 'partial',
    notes: [
      {
        code: 'toolAction',
        values: { tool: 'draw_flow' },
        text: 'Called the tool "draw_flow": name the integration action it is now.'
      }
    ]
  },
  {
    nodeId: 'decide',
    type: 'decision',
    step: null,
    outcome: 'not-converted',
    notes: [{ code: 'newCode', values: {}, text: 'A note the page has no text for.' }]
  },
  { nodeId: 'end', type: 'end', step: null, outcome: 'merged', notes: [] }
];

describe('ConvertReport', () => {
  it('lists what needs the admin first and folds away what carried over', () => {
    render(<ConvertReport source="old-flow" report={REPORT} />);
    expect(screen.getByRole('heading', { name: 'Converted from “old-flow”' })).toBeInTheDocument();
    expect(screen.getByText(/2 of 4 parts carried over\. 2 need you/)).toBeInTheDocument();
    const open = screen.getByTestId('convert-report-open');
    expect(within(open).getAllByTestId('convert-report-row')).toHaveLength(2);
    expect(within(open).getByText('draw')).toBeInTheDocument();
    expect(within(open).getByText('decide')).toBeInTheDocument();
    expect(within(open).queryByText('start')).not.toBeInTheDocument();
    expect(screen.getByText('Carried over (2)')).toBeInTheDocument();
  });

  it('shows a note in the page language by its code, else the server text', () => {
    render(<ConvertReport source="old-flow" report={REPORT} />);
    expect(screen.getByText('Rief das Werkzeug „draw_flow“ auf.')).toBeInTheDocument();
    expect(screen.getByText('A note the page has no text for.')).toBeInTheDocument();
  });

  it('says all carried over when nothing needs the admin', () => {
    render(<ConvertReport source="old-flow" report={[REPORT[0], REPORT[3]]} />);
    expect(screen.getByText(/All 2 parts carried over/)).toBeInTheDocument();
    expect(screen.queryByTestId('convert-report-open')).not.toBeInTheDocument();
  });
});
