// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';

/**
 * The delegation setting in the app editor (#3196): while the `subAgents`
 * feature is on, the Tools section offers Off, Normal (the default, stored by
 * leaving the field out) and Extensive. With the feature off it is not shown.
 */

jest.mock('react-i18next', () => {
  const translate = (key, defaultValue) => (typeof defaultValue === 'string' ? defaultValue : key);
  const i18n = { language: 'en' };
  return { useTranslation: () => ({ t: translate, i18n }) };
});

import ToolsConfigSection from '../../../client/src/features/admin/components/app-form/ToolsConfigSection';

const renderSection = props =>
  render(<ToolsConfigSection toolChoice={undefined} onToolChoiceChange={jest.fn()} {...props} />);

describe('the delegation setting of an app', () => {
  it('is not shown without the sub-agents feature', () => {
    renderSection({});
    expect(screen.queryByLabelText('Delegation to sub-agents')).not.toBeInTheDocument();
  });

  it('shows Normal for an app that sets none, and stores Normal by leaving it out', () => {
    const onDelegationChange = jest.fn();
    renderSection({ delegation: undefined, onDelegationChange });
    const select = screen.getByLabelText('Delegation to sub-agents');
    expect(select).toHaveValue('normal');
    expect(select).toHaveAccessibleDescription(/read-only tools/);

    fireEvent.change(select, { target: { value: 'extensive' } });
    expect(onDelegationChange).toHaveBeenLastCalledWith('extensive');
    fireEvent.change(select, { target: { value: 'off' } });
    expect(onDelegationChange).toHaveBeenLastCalledWith('off');
    fireEvent.change(select, { target: { value: 'normal' } });
    expect(onDelegationChange).toHaveBeenLastCalledWith(undefined);
  });

  it('shows the level an app sets', () => {
    renderSection({ delegation: 'off', onDelegationChange: jest.fn() });
    expect(screen.getByLabelText('Delegation to sub-agents')).toHaveValue('off');
  });
});
