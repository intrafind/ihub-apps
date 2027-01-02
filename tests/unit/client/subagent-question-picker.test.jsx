// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import '@testing-library/jest-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import SubAgentQuestionForm, {
  PICKER_FROM
} from '../../../client/src/features/chat/components/SubAgentQuestionForm';

/**
 * A sub-agent's question with many options: a list to search in place of one
 * radio button or checkbox per option.
 */

jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({
    t: (key, fallback) => (typeof fallback === 'string' ? fallback : key),
    i18n: { language: 'en' }
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../../../client/src/shared/announce/AnnouncerProvider', () => ({
  __esModule: true,
  useAnnounce: () => () => {}
}));

const options = count =>
  Array.from({ length: count }, (_, index) => ({
    value: `c${index + 1}`,
    label: `Country ${index + 1}`
  }));
const form = (inputType, count, onAnswer = jest.fn()) => {
  render(
    <SubAgentQuestionForm
      prompt={{ inputType, message: 'Which country?', options: options(count) }}
      submitting={false}
      onAnswer={onAnswer}
    />
  );
  return onAnswer;
};

describe('a question with options', () => {
  test('lists a few as radio buttons', () => {
    form('single_select', PICKER_FROM - 1);
    expect(screen.getAllByRole('radio')).toHaveLength(PICKER_FROM - 1);
    expect(screen.queryByTestId('subagent-question-picker')).not.toBeInTheDocument();
  });

  test('offers many in a list to search, and sends the picked one', () => {
    const onAnswer = form('single_select', 30);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Country 27' } });
    const found = screen.getAllByRole('option');
    expect(found).toHaveLength(1);
    fireEvent.click(found[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(onAnswer).toHaveBeenCalledWith({ value: 'c27' });
  });

  test('ticks several in the list and unticks one again', () => {
    const onAnswer = form('multi_select', 12);
    const pick = name => fireEvent.click(screen.getByRole('option', { name }));
    pick('Country 2');
    pick('Country 5');
    pick('Country 9');
    pick('Country 5');
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(onAnswer).toHaveBeenCalledWith({ value: ['c2', 'c9'] });
  });

  test('asks for an answer when nothing is picked', () => {
    const onAnswer = form('single_select', 12);
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByText('Enter an answer, or skip the question.')).toBeInTheDocument();
  });
});
