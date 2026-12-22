// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import LinesTextarea from '../../../client/src/features/admin/components/LinesTextarea';

function Harness({ onLines }) {
  const [lines, setLines] = useState([]);
  return (
    <LinesTextarea
      aria-label="Groups"
      lines={lines}
      onLines={next => {
        setLines(next);
        onLines(next);
      }}
    />
  );
}

describe('LinesTextarea', () => {
  it('keeps the new line while the admin types one item per line', () => {
    const onLines = jest.fn();
    render(<Harness onLines={onLines} />);
    const field = screen.getByLabelText('Groups');
    fireEvent.change(field, { target: { value: 'finance\n' } });
    expect(field.value).toBe('finance\n');
    expect(onLines).toHaveBeenLastCalledWith(['finance']);
    fireEvent.change(field, { target: { value: 'finance\nlegal' } });
    expect(onLines).toHaveBeenLastCalledWith(['finance', 'legal']);
    fireEvent.change(field, { target: { value: 'finance\nlegal\n\n' } });
    fireEvent.blur(field);
    expect(field.value).toBe('finance\nlegal');
  });
});
