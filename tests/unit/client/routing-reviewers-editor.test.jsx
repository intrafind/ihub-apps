// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The reviewer groups editor on Admin → Models → Routing (#4515): an entry
 * without groups says what is missing (Save waits for it), and a level the
 * settings no longer have stays visible so it can be unticked.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import RoutingReviewersEditor, {
  reviewerEntryComplete
} from '../../../client/src/features/admin/components/RoutingReviewersEditor';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key, fallback, values) =>
      String(fallback || _key).replace(/\{\{(\w+)\}\}/g, (_, name) => values?.[name] ?? '')
  })
}));

jest.mock('../../../client/src/shared/components/Icon', () => () => null);

const levels = [{ id: 'internal' }, { id: 'confidential' }];
const levelName = id => id;

test('an entry needs at least one group', () => {
  expect(reviewerEntryComplete({ groups: [] })).toBe(false);
  expect(reviewerEntryComplete({})).toBe(false);
  expect(reviewerEntryComplete({ groups: ['legal'] })).toBe(true);
});

test('a new entry says that a group is missing', () => {
  const onChange = jest.fn();
  const { rerender } = render(
    <RoutingReviewersEditor
      reviewers={[]}
      levels={levels}
      levelName={levelName}
      onChange={onChange}
    />
  );
  fireEvent.click(screen.getByTestId('routing-reviewer-add'));
  const added = onChange.mock.calls[0][0];
  expect(added).toHaveLength(1);
  rerender(
    <RoutingReviewersEditor
      reviewers={added}
      levels={levels}
      levelName={levelName}
      onChange={onChange}
    />
  );
  expect(screen.getByText(/Name at least one group/)).toBeTruthy();
  expect(screen.getByLabelText('Groups that review').getAttribute('aria-invalid')).toBe('true');
});

test('a level that no longer exists can be unticked', () => {
  const onChange = jest.fn();
  render(
    <RoutingReviewersEditor
      reviewers={[{ groups: ['legal'], levels: ['top-secret', 'internal'] }]}
      levels={levels}
      levelName={levelName}
      onChange={onChange}
    />
  );
  fireEvent.click(screen.getByLabelText('top-secret (no such level)'));
  expect(onChange).toHaveBeenCalledWith([{ groups: ['legal'], levels: ['internal'] }]);
});

test('picks a reviewing group from the groups of the installation', () => {
  const onChange = jest.fn();
  render(
    <RoutingReviewersEditor
      reviewers={[{ groups: [] }]}
      levels={levels}
      levelName={levelName}
      availableGroups={[{ id: 'legal', name: 'Legal' }]}
      onChange={onChange}
    />
  );
  const field = screen.getByLabelText('Groups that review');
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: 'leg' } });
  fireEvent.click(screen.getByRole('option', { name: /Legal/ }));
  expect(onChange).toHaveBeenCalledWith([{ groups: ['legal'] }]);
});

test('removing an entry keeps the others', () => {
  const onChange = jest.fn();
  render(
    <RoutingReviewersEditor
      reviewers={[{ groups: ['a'] }, { groups: ['b'] }]}
      levels={levels}
      levelName={levelName}
      onChange={onChange}
    />
  );
  fireEvent.click(screen.getAllByText('Remove reviewer group')[0]);
  expect(onChange).toHaveBeenCalledWith([{ groups: ['b'] }]);
});
