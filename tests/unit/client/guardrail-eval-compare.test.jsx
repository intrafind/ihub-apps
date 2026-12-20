// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Comparing two guardrail evaluations and the threshold table (#4433 slice 4).
 *
 * Pinned here: a change is "better" or "worse" by the number's direction
 * (recall up is better, missed up is worse) and is said in words, not colour;
 * the same guardrail is compared on both sides when both runs have it; the
 * compare page warns when the runs used different or changed sample texts;
 * the threshold table lists precision and recall at each minimum confidence.
 */
import { act, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AdminGuardrailEvalComparePage from '../../../client/src/features/admin/pages/AdminGuardrailEvalComparePage';
import EvalThresholdTable from '../../../client/src/features/admin/components/guardrails/EvalThresholdTable';
import {
  changeOf,
  comparability,
  defaultPair,
  kindRows
} from '../../../client/src/features/admin/components/guardrails/evalCompare';
import { fetchEvalRun } from '../../../client/src/api/guardrailEvalAdminApi';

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
jest.mock('../../../client/src/api/guardrailEvalAdminApi', () => ({
  fetchEvalRun: jest.fn(),
  fetchEvalSets: jest.fn(() => Promise.resolve([]))
}));
jest.mock('../../../client/src/api/guardrailsAdminApi', () => ({
  fetchGuardrails: jest.fn(() => Promise.resolve({ items: [] }))
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  getAdminApiErrorMessage: error => error?.message || 'error'
}));

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

const RATIO = { ratio: true, higherIsBetter: true };
const COUNT_LOWER = { ratio: false, higherIsBetter: false };

function detector(key, iban, email) {
  return {
    key,
    type: 'guardrail',
    overall: { precision: 0.9, recall: iban.recall, missed: iban.missed, invented: 1 },
    byKind: {
      iban: { covered: true, precision: 1, invented: 0, ...iban },
      ...(email ? { email: { covered: true, precision: 1, invented: 0, ...email } } : {}),
      name: { covered: false, expected: 12 }
    }
  };
}

function run(id, { setId = 'shipped-de-mixed-v1', hash = 'sha256:a', detectors }) {
  return {
    id,
    state: 'done',
    setId,
    setContentHash: hash,
    createdAt: `2026-12-20T1${id.length}:00:00Z`,
    detectors
  };
}

describe('compare rules', () => {
  it('reads a change by the direction of the number', () => {
    expect(changeOf(0.8, 0.9, RATIO)).toEqual({ delta: 10, direction: 'better' });
    expect(changeOf(0.9, 0.8, RATIO)).toEqual({ delta: -10, direction: 'worse' });
    expect(changeOf(3, 1, COUNT_LOWER)).toEqual({ delta: -2, direction: 'better' });
    expect(changeOf(1, 1, COUNT_LOWER)).toEqual({ delta: 0, direction: 'same' });
    expect(changeOf(null, 0.5, RATIO)).toBeNull();
  });

  it('pairs the same guardrail when both runs have it, else the first of each', () => {
    const a = { detectors: [{ key: 'builtin:email' }, { key: 'guardrail:pd' }] };
    const b = { detectors: [{ key: 'guardrail:pd' }] };
    expect(defaultPair(a, b)).toEqual({ left: 'guardrail:pd', right: 'guardrail:pd' });
    expect(defaultPair({ detectors: [{ key: 'x' }] }, { detectors: [{ key: 'y' }] })).toEqual({
      left: 'x',
      right: 'y'
    });
  });

  it('lists the kinds of both sides and says when texts differ', () => {
    const rows = kindRows({ byKind: { iban: {} } }, { byKind: { email: {}, iban: {} } });
    expect(rows.map(row => row.kind)).toEqual(['iban', 'email']);
    expect(rows[1].left).toBeNull();
    expect(comparability({ setId: 'a' }, { setId: 'b' })).toBe('otherSet');
    expect(
      comparability({ setId: 'a', setContentHash: 'x' }, { setId: 'a', setContentHash: 'y' })
    ).toBe('setChanged');
    expect(
      comparability({ setId: 'a', setContentHash: 'x' }, { setId: 'a', setContentHash: 'x' })
    ).toBeNull();
  });
});

function renderCompare(left, right) {
  fetchEvalRun.mockImplementation(id => Promise.resolve(id === left.id ? left : right));
  return render(
    <MemoryRouter
      initialEntries={[`/admin/guardrails/evaluation/compare?left=${left.id}&right=${right.id}`]}
    >
      <Routes>
        <Route
          path="/admin/guardrails/evaluation/compare"
          element={<AdminGuardrailEvalComparePage />}
        />
      </Routes>
    </MemoryRouter>
  );
}

describe('compare page', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows each number before and after, and the change in words', async () => {
    renderCompare(
      run('run_a', {
        detectors: [detector('guardrail:pd', { recall: 0.8, missed: 2, expected: 10, right: 8 })]
      }),
      run('run_bb', {
        detectors: [
          detector(
            'guardrail:pd',
            { recall: 0.9, missed: 1, expected: 10, right: 9 },
            { recall: 1, missed: 0, expected: 4, right: 4 }
          )
        ]
      })
    );
    await flush();
    const table = screen.getByTestId('eval-compare-table');
    const iban = within(table).getByRole('row', { name: /iban/i });
    expect(iban).toHaveTextContent('80 %');
    expect(iban).toHaveTextContent('90 %');
    expect(iban).toHaveTextContent('+10 pts');
    expect(iban).toHaveTextContent('−1');
    expect(iban).toHaveTextContent('better');
    expect(iban).not.toHaveTextContent('worse');
    // A kind only the second run has shows a dash on the first side.
    expect(within(table).getByRole('row', { name: /e-mail|email/i })).toHaveTextContent('–');
    // A kind neither side can find is named once, under the table.
    expect(within(table).queryByRole('row', { name: /^name/i })).not.toBeInTheDocument();
    expect(screen.getByText(/Not covered by either/)).toBeInTheDocument();
    expect(screen.queryByTestId('eval-compare-warning')).not.toBeInTheDocument();
  });

  it('warns when the sample texts changed between the runs', async () => {
    renderCompare(
      run('run_a', { detectors: [detector('g', { recall: 1, missed: 0 })] }),
      run('run_bb', { hash: 'sha256:b', detectors: [detector('g', { recall: 1, missed: 0 })] })
    );
    await flush();
    expect(screen.getByTestId('eval-compare-warning')).toHaveTextContent(
      'The sample texts changed'
    );
  });
});

describe('threshold table', () => {
  it('lists precision and recall at each minimum confidence', () => {
    render(
      <EvalThresholdTable
        title="PII model"
        rows={[
          { threshold: 0.5, precision: 0.8, recall: 1 },
          { threshold: 0.9, precision: 1, recall: 0.5 }
        ]}
      />
    );
    const rows = screen.getAllByRole('row');
    expect(rows[1]).toHaveTextContent('0.5');
    expect(rows[1]).toHaveTextContent('80 %');
    expect(rows[2]).toHaveTextContent('0.9');
    expect(rows[2]).toHaveTextContent('50 %');
    expect(screen.getByRole('heading', { name: 'By confidence: PII model' })).toBeInTheDocument();
  });

  it('shows nothing for a detector without confidences', () => {
    const { container } = render(<EvalThresholdTable title="Patterns" rows={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
