// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { fieldErrorAttributes, fieldErrorId } from '../utils/fieldErrors';
import { HELP_CLASS, INPUT_CLASS, LABEL_CLASS, SECONDARY_BUTTON_CLASS } from './formStyles';
import RequiredMark from './RequiredMark';

/** One labelled input of a server row, with its message below. */
function EndpointInput({ field, label, required = false, error, onChange, className, ...input }) {
  return (
    <div className={className}>
      <label htmlFor={field} className={LABEL_CLASS}>
        {label}
        {required && <RequiredMark />}
      </label>
      <input
        id={field}
        name={field}
        onChange={event => onChange(event.target.value)}
        className={INPUT_CLASS}
        {...fieldErrorAttributes(field, error)}
        {...input}
      />
      {error && (
        <p id={fieldErrorId(field)} className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The servers of a chat model that runs on several (`endpoints`): the address
 * of each, and its own model name, concurrency and API key where they differ from the
 * model's. For a model with one `url` it only offers to add a second server.
 *
 * @param {Object} props
 * @param {Object} props.model - The model as the form holds it
 * @param {Object<string, string>} props.errors - The visible messages by field path
 * @param {(model: Object) => void} props.onChange - Gets the whole changed model: the first
 *   server moves between `url` and `endpoints`
 */
function ModelEndpointsField({ model, errors, onChange }) {
  const { t } = useTranslation();
  const endpoints = model.endpoints || [];

  const setEndpoints = next => onChange({ ...model, endpoints: next });
  const change = (index, field, value) =>
    setEndpoints(endpoints.map((item, i) => (i === index ? { ...item, [field]: value } : item)));

  const add = () => {
    const current = endpoints.length ? endpoints : [{ url: model.url || '' }];
    onChange({ ...model, url: '', endpoints: [...current, { url: '' }] });
  };

  const remove = index => {
    const left = endpoints.filter((_, i) => i !== index);
    const [last] = left;
    // One server without settings of its own is a plain API URL again.
    if (left.length === 1 && !last.apiKey && !last.concurrency && !last.modelId) {
      const { endpoints: _list, ...rest } = model;
      onChange({ ...rest, url: last.url });
    } else {
      setEndpoints(left);
    }
  };

  const addButton = (
    <button type="button" onClick={add} className={SECONDARY_BUTTON_CLASS}>
      <Icon name="plus" size="sm" />
      {t('admin.models.endpoints.add', 'Add another server')}
    </button>
  );

  if (!endpoints.length) {
    return (
      <div className="col-span-6">
        {addButton}
        <p className={HELP_CLASS}>
          {t(
            'admin.models.endpoints.addHint',
            'For a model you run on several servers, for example one per graphics card.'
          )}
        </p>
      </div>
    );
  }

  return (
    <fieldset className="col-span-6" data-testid="model-endpoints">
      <legend className={LABEL_CLASS}>{t('admin.models.endpoints.title', 'Servers')}</legend>
      <p className={HELP_CLASS}>
        {t(
          'admin.models.endpoints.hint',
          'Normally each server runs the same model. iHub spreads the chats over them, keeps each chat on one server and skips a server that does not answer. If a server knows the model under another name, enter that name as its API Model ID.'
        )}
      </p>
      <ol className="mt-3 space-y-3">
        {endpoints.map((endpoint, index) => (
          // The list has no other identity than its order; inputs are controlled.
          <li
            key={index}
            className="rounded-md border border-line p-3 grid grid-cols-1 sm:grid-cols-6 gap-3"
          >
            <div className="sm:col-span-6 flex items-center justify-between">
              <span className="text-sm font-medium text-admin-fg dark:text-admin-fg-dark">
                {t('admin.models.endpoints.server', 'Server {{number}}', { number: index + 1 })}
              </span>
              {endpoints.length > 1 && (
                <button
                  type="button"
                  onClick={() => remove(index)}
                  aria-label={t('admin.models.endpoints.remove', 'Remove server {{number}}', {
                    number: index + 1
                  })}
                  className="p-2 text-admin-fg-muted dark:text-admin-fg-muted-dark hover:text-danger"
                >
                  <Icon name="trash" size="sm" />
                </button>
              )}
            </div>
            <EndpointInput
              className="sm:col-span-6"
              field={`endpoints.${index}.url`}
              label={t('admin.models.fields.url')}
              required
              type="text"
              inputMode="url"
              value={endpoint.url || ''}
              onChange={value => change(index, 'url', value)}
              placeholder="https://gpu-01.example.com/v1/chat/completions"
              error={errors[`endpoints.${index}.url`]}
            />
            <EndpointInput
              className="sm:col-span-6"
              field={`endpoints.${index}.modelId`}
              label={t('admin.models.fields.modelId')}
              type="text"
              value={endpoint.modelId || ''}
              onChange={value => change(index, 'modelId', value)}
              placeholder={t('admin.models.endpoints.likeModel', 'As the model')}
              error={errors[`endpoints.${index}.modelId`]}
            />
            <EndpointInput
              className="sm:col-span-2"
              field={`endpoints.${index}.concurrency`}
              label={t('admin.models.fields.concurrency')}
              type="number"
              min={1}
              max={100}
              value={endpoint.concurrency ?? ''}
              onChange={value =>
                change(index, 'concurrency', value === '' ? undefined : Number(value))
              }
              placeholder={t('admin.models.endpoints.likeModel', 'As the model')}
              error={errors[`endpoints.${index}.concurrency`]}
            />
            <EndpointInput
              className="sm:col-span-4"
              field={`endpoints.${index}.apiKey`}
              label={t('admin.models.fields.apiKey')}
              type="password"
              autoComplete="new-password"
              value={endpoint.apiKey || ''}
              onChange={value => change(index, 'apiKey', value)}
              placeholder={t('admin.models.endpoints.likeModel', 'As the model')}
              error={errors[`endpoints.${index}.apiKey`]}
            />
          </li>
        ))}
      </ol>
      <div className="mt-3">{addButton}</div>
    </fieldset>
  );
}

export default ModelEndpointsField;
