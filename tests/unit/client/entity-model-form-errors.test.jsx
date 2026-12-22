// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * An entity model whose files run in iHub has no URL, and the form hides the
 * field: its validation must not ask for one.
 */
import { modelFieldErrors } from '../../../client/src/features/admin/components/ModelFormEditor';

jest.mock('../../../client/src/utils/runtimeBasePath', () => ({
  buildApiUrl: path => `/api${path}`,
  getBasePath: () => '',
  buildPath: path => path
}));
jest.mock('../../../client/src/api/adminApi', () => ({ makeAdminApiCall: jest.fn() }));
jest.mock('../../../client/src/api', () => ({}));
jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: () => null
}));

const t = key => key;
const options = { isNewModel: true, takenIds: [] };
const onnx = {
  id: 'privaite-pii-minilm',
  modelType: 'entities',
  provider: 'onnx',
  name: { en: 'PrivAiTe' },
  description: { en: 'Finds names' },
  entities: { kinds: { PERSON: 'name' }, catalogueId: 'privaite-pii-minilm' }
};

describe('saving an entity model', () => {
  test('needs no URL for model files in iHub', () => {
    expect(modelFieldErrors(onnx, null, t, options).url).toBeUndefined();
  });

  test('still needs a URL for an NER service', () => {
    const service = { ...onnx, provider: 'ner-service', modelId: 'pii' };
    expect(modelFieldErrors(service, null, t, options).url).toBeDefined();
  });
});
