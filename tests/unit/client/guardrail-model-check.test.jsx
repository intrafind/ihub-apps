// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The model check of a guardrail on the admin page (#4435).
 *
 * Pinned here: the model picker offers chat models that are on and can
 * answer in JSON, and marks one that cannot; a template fills in the rule
 * and the categories; categories keep what the admin types; the share of
 * chats is stored as a fraction.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import GuardrailModelCheckFields, {
  canCheck,
  parseCategories
} from '../../../client/src/features/admin/components/guardrails/GuardrailModelCheckFields';
import { modelCheckTemplate } from '../../../shared/guardrails/modelCheckTemplates.js';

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

const MODELS = [
  { id: 'local-small', name: { en: 'Local small' }, provider: 'local' },
  { id: 'cloud', name: { en: 'Cloud' }, provider: 'openai' },
  { id: 'off', name: { en: 'Off' }, provider: 'openai', enabled: false },
  { id: 'ner', name: { en: 'NER' }, provider: 'onnx', modelType: 'entities' },
  { id: 'ia', name: { en: 'iAssistant' }, provider: 'iassistant-conversation' }
];

const DETECTOR = {
  type: 'modelCheck',
  model: '',
  policy: 'Flag jokes.',
  categories: ['off_topic']
};

function renderFields(detector = DETECTOR) {
  const onChange = jest.fn();
  render(
    <GuardrailModelCheckFields
      detector={detector}
      models={MODELS}
      onChange={onChange}
      onRemove={() => {}}
    />
  );
  return onChange;
}

describe('model check fields', () => {
  it('offers chat models that are on and can answer in JSON', () => {
    expect(MODELS.filter(canCheck).map(model => model.id)).toEqual(['local-small', 'cloud']);
    renderFields();
    const options = screen
      .getAllByRole('option')
      .map(option => option.getAttribute('value'))
      .filter(Boolean);
    expect(options).toContain('local-small');
    expect(options).not.toContain('ner');
    expect(options).not.toContain('off');
  });

  it('marks a chosen model that cannot check', () => {
    renderFields({ ...DETECTOR, model: 'off' });
    expect(screen.getByLabelText('Checking model')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(/switched off or cannot answer in JSON/)).toBeInTheDocument();
  });

  it('fills in the rule and the categories from a template', () => {
    const onChange = renderFields();
    fireEvent.change(screen.getByLabelText('Start from'), {
      target: { value: 'promptInjection' }
    });
    const template = modelCheckTemplate('promptInjection');
    expect(onChange).toHaveBeenCalledWith({
      template: 'promptInjection',
      policy: template.policy,
      categories: [...template.categories]
    });
  });

  it('reads categories at commas and spaces, without repeats', () => {
    expect(parseCategories('injection, jailbreak  injection,')).toEqual(['injection', 'jailbreak']);
    const onChange = renderFields();
    fireEvent.change(screen.getByLabelText('Categories'), {
      target: { value: 'off_topic, jokes, ' }
    });
    expect(onChange).toHaveBeenLastCalledWith({ categories: ['off_topic', 'jokes'] });
  });

  it('marks categories the server would refuse', () => {
    renderFields({ ...DETECTOR, categories: ['Off-Topic'] });
    expect(screen.getByLabelText('Categories')).toHaveAttribute('aria-invalid', 'true');
  });

  it('stores the share of chats as a fraction, and 100 % as the default', () => {
    const onChange = renderFields();
    const share = screen.getByLabelText('Share of chats checked (%)');
    fireEvent.change(share, { target: { value: '10' } });
    expect(onChange).toHaveBeenLastCalledWith({ sampleRate: 0.1 });
    fireEvent.change(share, { target: { value: '100' } });
    expect(onChange).toHaveBeenLastCalledWith({ sampleRate: undefined });
  });
});

describe('a model check that acts', () => {
  it('asks when a blocking check stops the answer, and keeps the choice', () => {
    const onChange = jest.fn();
    render(
      <GuardrailModelCheckFields
        detector={{ ...DETECTOR, timing: 'interrupt' }}
        models={MODELS}
        action="block"
        onChange={onChange}
        onRemove={() => {}}
      />
    );
    const timing = screen.getByTestId('guardrail-model-check-timing');
    expect(timing).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Hold the answer|hold/i));
    expect(onChange).toHaveBeenCalledWith({ timing: 'hold' });
  });

  it('has no timing for a warning, and checks every chat when it acts', () => {
    render(
      <GuardrailModelCheckFields
        detector={DETECTOR}
        models={MODELS}
        action="warn"
        onChange={() => {}}
        onRemove={() => {}}
      />
    );
    expect(screen.queryByTestId('guardrail-model-check-timing')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Share of chats checked (%)')).toBeDisabled();
  });
});
