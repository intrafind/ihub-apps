// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * A chat model on several servers (#3692): what the form checks, what it
 * saves, and how one address becomes a list and back.
 */
import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ModelFormEditor, {
  modelFieldErrors
} from '../../../client/src/features/admin/components/ModelFormEditor';
import ModelEndpointsField from '../../../client/src/features/admin/components/ModelEndpointsField';
import { withoutDroppedParts } from '../../../client/src/features/admin/utils/modelPayload';

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: path => `/api${path}`,
  getBasePath: () => '',
  buildPath: path => path
}));
jest.mock('../../../client/src/api/adminApi', () => ({
  makeAdminApiCall: jest.fn(async () => ({ data: {} }))
}));
jest.mock('../../../client/src/api', () => ({}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, _fallback, values) => key + (values?.number ?? ''),
    i18n: { language: 'en' }
  })
}));

const ONE = 'http://gpu-1:8000/v1/chat/completions';
const TWO = 'http://gpu-2:8000/v1/chat/completions';
const model = {
  id: 'qwen',
  modelId: 'qwen',
  provider: 'openai',
  name: { en: 'Qwen' },
  description: { en: 'Qwen' },
  contextWindow: 1000,
  maxOutputTokens: 100
};
const errorsOf = urls =>
  modelFieldErrors({ ...model, url: '', endpoints: urls.map(url => ({ url })) }, null, k => k, {
    isNewModel: true,
    takenIds: []
  });

describe('checking the servers', () => {
  test('asks for no API URL when there are servers', () => {
    expect(errorsOf([ONE, TWO])).toEqual({});
  });

  test('names each address that is missing, wrong or there twice', () => {
    const errors = errorsOf([ONE, '', 'gpu-3', ONE]);
    expect(Object.keys(errors)).toEqual(['endpoints.1.url', 'endpoints.2.url', 'endpoints.3.url']);
    expect(errors['endpoints.3.url']).toBe('admin.models.endpoints.duplicate');
  });

  test('accepts an address from an environment variable', () => {
    expect(errorsOf([ONE, '${GPU_2_URL}'])).toEqual({});
  });
});

describe('saving the servers', () => {
  test('drops the URL, empty settings and the fields only the server sets', () => {
    const saved = withoutDroppedParts({
      ...model,
      url: '',
      endpoints: [
        { url: ` ${ONE} `, modelId: ' ', apiKey: '', concurrency: undefined },
        {
          url: TWO,
          modelId: ' b ',
          apiKey: 'k',
          concurrency: 8,
          apiKeySet: true,
          apiKeyMasked: '••••'
        }
      ]
    });
    expect(saved).not.toHaveProperty('url');
    expect(saved.endpoints).toEqual([
      { url: ONE },
      { url: TWO, modelId: 'b', apiKey: 'k', concurrency: 8 }
    ]);
  });

  test('leaves a model with one URL as it is', () => {
    const saved = withoutDroppedParts({ ...model, url: ONE });
    expect(saved.url).toBe(ONE);
    expect(saved).not.toHaveProperty('endpoints');
  });
});

describe('the list of servers', () => {
  let current;
  function Form({ start }) {
    const [value, setValue] = useState(start);
    current = value;
    return <ModelEndpointsField model={value} errors={{}} onChange={setValue} />;
  }
  const click = name => fireEvent.click(screen.getByRole('button', { name }));

  test('starts from the URL of the model and goes back to it', () => {
    render(<Form start={{ ...model, url: ONE }} />);
    expect(screen.queryByTestId('model-endpoints')).toBeNull();

    click('admin.models.endpoints.add');
    expect(current).toMatchObject({ url: '', endpoints: [{ url: ONE }, { url: '' }] });

    click('admin.models.endpoints.remove2');
    expect(current.url).toBe(ONE);
    expect(current).not.toHaveProperty('endpoints');
  });

  test('keeps a last server that has settings of its own', () => {
    render(<Form start={{ ...model, endpoints: [{ url: ONE, concurrency: 4 }, { url: TWO }] }} />);
    click('admin.models.endpoints.remove2');
    expect(current.endpoints).toEqual([{ url: ONE, concurrency: 4 }]);
  });

  test('takes a model name for one server', () => {
    const { container } = render(
      <Form start={{ ...model, endpoints: [{ url: ONE }, { url: TWO }] }} />
    );
    fireEvent.change(container.querySelector('[id="endpoints.1.modelId"]'), {
      target: { value: 'served-name' }
    });
    expect(current.endpoints).toEqual([{ url: ONE }, { url: TWO, modelId: 'served-name' }]);
  });
});

describe('the model form', () => {
  test('shows the URL field again when the model type cannot have several servers', async () => {
    const start = { ...model, modelType: 'chat', url: '', endpoints: [{ url: ONE }, { url: TWO }] };
    function Form() {
      const [value, setValue] = useState(start);
      return <ModelFormEditor value={value} onChange={setValue} />;
    }
    const { container } = render(<Form />);
    expect(container.querySelector('#url')).toBeNull();
    await act(async () => {
      fireEvent.change(container.querySelector('#modelType'), {
        target: { value: 'transcription' }
      });
    });
    expect(screen.queryByTestId('model-endpoints')).toBeNull();
    expect(container.querySelector('#url')).not.toBeNull();
  });
});
