// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ModelClearanceDialog from '../../../client/src/features/chat/components/ModelClearanceDialog';
import { routingSentence } from '../../../client/src/features/chat/utils/routingReason';

/**
 * Enforce mode of automatic model routing (#2900, step 6): the dialog about a
 * model picked by hand that is not approved for the chat offers only the ways
 * out the server allows; the masked resend and the answer sentence of a
 * rerouted turn.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key, fallback, params = {}) => {
      const options = typeof fallback === 'object' && fallback ? fallback : params;
      const text =
        typeof fallback === 'string' ? fallback : (options.defaultValue ?? key.split('.').at(-1));
      return String(text).replace(/\{\{(\w+)\}\}/g, (_, name) =>
        options[name] === undefined ? '' : String(options[name])
      );
    }
  })
}));
jest.mock('../../../client/src/shared/components/Icon', () => () => null);
jest.mock('../../../client/src/shared/hooks/useFeatureFlags', () => () => ({}));

const ROUTER = {
  id: 'auto',
  router: true,
  name: { en: 'Automatic' },
  levels: [
    { id: 'public', name: { en: 'Public' } },
    { id: 'confidential', name: { en: 'Confidential' } }
  ]
};
const MODELS = [
  ROUTER,
  { id: 'cloud', name: { en: 'Cloud GPT' } },
  { id: 'onprem', name: { en: 'On-prem Mistral' } }
];

const details = (overrides = {}) => ({
  modelId: 'cloud',
  level: 'confidential',
  because: 'rule',
  kinds: ['iban'],
  clearedModels: ['onprem'],
  canOverride: false,
  reasonRequired: true,
  canDismiss: false,
  canConfirm: false,
  maskKinds: null,
  ...overrides
});

describe('ModelClearanceDialog', () => {
  it('says why and offers the approved models, nothing else by default', () => {
    const onAnswer = jest.fn();
    render(<ModelClearanceDialog details={details()} models={MODELS} onAnswer={onAnswer} />);
    expect(
      screen.getByText('Cloud GPT is not approved for Confidential content. Nothing was sent.')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Your chat counts as Confidential because it holds iban.')
    ).toBeInTheDocument();
    expect(screen.queryByTestId('model-clearance-send-anyway')).toBeNull();
    expect(screen.queryByTestId('model-clearance-dismiss')).toBeNull();
    expect(screen.queryByTestId('model-clearance-mask')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'On-prem Mistral' }));
    expect(onAnswer).toHaveBeenCalledWith({ choice: 'useModel', modelId: 'onprem' });
  });

  it('lets an expert send anyway only with a reason when one is required', () => {
    const onAnswer = jest.fn();
    render(
      <ModelClearanceDialog
        details={details({ canOverride: true })}
        models={MODELS}
        onAnswer={onAnswer}
      />
    );
    fireEvent.click(screen.getByTestId('model-clearance-send-anyway'));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByText('Say why you send it anyway.')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('model-clearance-reason'), {
      target: { value: 'Test account' }
    });
    fireEvent.click(screen.getByTestId('model-clearance-send-anyway'));
    expect(onAnswer).toHaveBeenCalledWith({
      choice: 'override',
      kind: 'expert',
      reason: 'Test account'
    });
  });

  it('offers an expert both Send anyway and The classification is wrong', () => {
    render(
      <ModelClearanceDialog
        details={details({ canOverride: true, canDismiss: true })}
        models={MODELS}
        onAnswer={jest.fn()}
      />
    );
    expect(screen.getByTestId('model-clearance-send-anyway')).toBeInTheDocument();
    expect(screen.getByTestId('model-clearance-dismiss')).toBeInTheDocument();
  });

  it('names models by id when the chat passes no model list', () => {
    render(<ModelClearanceDialog details={details()} models={null} onAnswer={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'onprem' })).toBeInTheDocument();
  });

  it('offers "The classification is wrong", "Mask and edit" and a confirmation where allowed', () => {
    const onAnswer = jest.fn();
    render(
      <ModelClearanceDialog
        details={details({ canDismiss: true, canConfirm: true, maskKinds: ['iban'] })}
        models={MODELS}
        onAnswer={onAnswer}
      />
    );
    fireEvent.click(screen.getByTestId('model-clearance-mask'));
    expect(onAnswer).toHaveBeenLastCalledWith({ choice: 'sendMasked' });
    fireEvent.change(screen.getByTestId('model-clearance-reason'), {
      target: { value: 'Our own team' }
    });
    fireEvent.click(screen.getByTestId('model-clearance-dismiss'));
    expect(onAnswer).toHaveBeenLastCalledWith({
      choice: 'override',
      kind: 'dismiss',
      reason: 'Our own team'
    });
    fireEvent.click(screen.getByTestId('model-clearance-confirm'));
    expect(onAnswer).toHaveBeenLastCalledWith({ choice: 'override', kind: 'confirm', reason: '' });
    fireEvent.click(screen.getByTestId('model-clearance-edit'));
    expect(onAnswer).toHaveBeenLastCalledWith({ choice: 'edit' });
  });
});

describe('a rerouted answer', () => {
  it('names the model picked and the one that answered', () => {
    const t = (key, fallback, params = {}) =>
      String(fallback).replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name] ?? ''));
    const sentence = routingSentence(
      { level: 'confidential', because: 'chat', kinds: [], rerouted: { from: 'cloud' } },
      ROUTER,
      'On-prem Mistral',
      t,
      'en',
      'Cloud GPT'
    );
    expect(sentence).toBe(
      'Cloud GPT is not approved for this chat, so On-prem Mistral answered. An earlier message put this chat at Confidential.'
    );
  });
});

describe('masking a refused message', () => {
  it('puts placeholders where the detectors find the kinds', () => {
    const { maskedSendArgs } = require('../../../client/src/features/chat/utils/clearanceRefusal');
    const args = {
      apiMessage: { content: 'Pay DE02 1203 0000 0000 2020 51 today' },
      displayMessage: {
        content: 'x',
        meta: { rawContent: 'Pay DE02 1203 0000 0000 2020 51 today' }
      }
    };
    const masked = maskedSendArgs(args, ['iban']);
    expect(masked.apiMessage.content).toBe("Pay <pii type='iban' id='1'/> today");
    expect(masked.displayMessage.meta.rawContent).toBe("Pay <pii type='iban' id='1'/> today");
    expect(maskedSendArgs(args, [])).toBe(args);
  });

  it('masks the answers of a workflow form as well, and leaves its files', () => {
    const { maskedSendArgs } = require('../../../client/src/features/chat/utils/clearanceRefusal');
    const iban = 'DE02 1203 0000 0000 2020 51';
    const file = { fileName: 'bill.txt', fileType: 'text/plain', content: iban };
    // A field may be called like a part of a file: its type decides, not its name.
    const {
      chatStartOf
    } = require('../../../client/src/features/workflows/utils/workflowChatStart');
    const types = { fileName: 'text', to: 'text', lines: 'lines', data: 'data', files: 'files' };
    const workflow = {
      id: 'pay',
      name: 'Pay',
      schemaVersion: 2,
      steps: [
        {
          id: 'start',
          kind: 'start',
          inputs: Object.fromEntries(Object.entries(types).map(([name, type]) => [name, { type }]))
        }
      ]
    };
    const { workflowStart } = chatStartOf(
      workflow,
      {
        fileName: 'bill',
        to: iban,
        lines: ['a', iban],
        data: { fileName: 'x', source: { kind: 'account', account: iban } },
        files: [file]
      },
      'en',
      key => key
    );
    const masked = maskedSendArgs(
      {
        apiMessage: { content: `Pay\nTo: ${iban}`, workflowStart },
        displayMessage: { content: 'x', meta: { rawContent: `Pay\nTo: ${iban}`, workflowStart } }
      },
      ['iban']
    );
    const hidden = "<pii type='iban' id='1'/>";
    const inputs = {
      fileName: 'bill',
      to: hidden,
      lines: ['a', hidden],
      data: { fileName: 'x', source: { kind: 'account', account: hidden } },
      files: [file]
    };
    expect(masked.apiMessage.workflowStart.inputs).toEqual(inputs);
    expect(masked.displayMessage.meta.workflowStart).toMatchObject({ workflowId: 'pay', inputs });
  });
});

describe('ModelClearanceDialog: approval requests', () => {
  it('asks for a reason before it files a request', () => {
    const onAnswer = jest.fn();
    render(
      <ModelClearanceDialog
        details={details({ canRequestReview: true })}
        models={MODELS}
        onAnswer={onAnswer}
      />
    );
    expect(screen.getByText(/They will read this chat, its attached files/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('model-clearance-request-review'));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByText('Say why you need this model.')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('model-clearance-reason'), {
      target: { value: 'Contract review' }
    });
    fireEvent.click(screen.getByTestId('model-clearance-request-review'));
    expect(onAnswer).toHaveBeenCalledWith({
      choice: 'override',
      kind: 'review',
      reason: 'Contract review'
    });
  });

  it('shows an open request and offers to withdraw it', () => {
    const onAnswer = jest.fn();
    render(
      <ModelClearanceDialog
        details={details({
          canRequestReview: false,
          review: {
            id: 'rrev_1',
            status: 'open',
            modelId: 'cloud',
            createdAt: '2026-12-21T10:00:00Z'
          }
        })}
        models={MODELS}
        onAnswer={onAnswer}
      />
    );
    expect(screen.getByTestId('model-clearance-review-open')).toHaveTextContent('Cloud GPT');
    expect(screen.queryByTestId('model-clearance-request-review')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('model-clearance-withdraw-review'));
    expect(onAnswer).toHaveBeenCalledWith({ choice: 'withdrawReview', reviewId: 'rrev_1' });
  });

  it('says why a request was rejected', () => {
    render(
      <ModelClearanceDialog
        details={details({
          canRequestReview: true,
          review: {
            id: 'rrev_1',
            status: 'rejected',
            modelId: 'cloud',
            rejectReason: 'use_approved_model',
            note: 'Use On-prem.'
          }
        })}
        models={MODELS}
        onAnswer={jest.fn()}
      />
    );
    expect(screen.getByTestId('model-clearance-review-rejected')).toHaveTextContent(
      'an approved model can do this. Use On-prem.'
    );
  });

  it('confirms a filed request without the other ways out', () => {
    render(
      <ModelClearanceDialog
        details={{
          requested: true,
          modelId: 'cloud',
          review: { id: 'rrev_1', status: 'open', modelId: 'cloud' }
        }}
        models={MODELS}
        onAnswer={jest.fn()}
      />
    );
    expect(screen.getByText('Approval requested')).toBeInTheDocument();
    expect(screen.getByTestId('model-clearance-review-requested')).toHaveTextContent('Cloud GPT');
    expect(screen.queryByTestId('model-clearance-review-open')).not.toBeInTheDocument();
    expect(screen.getByTestId('model-clearance-withdraw-review')).toBeInTheDocument();
  });

  test('a late confirmation does not say the message is back in the box', () => {
    render(
      <ModelClearanceDialog
        details={{
          requested: true,
          late: true,
          modelId: 'cloud',
          review: { id: 'rrev_1', status: 'open', modelId: 'cloud' }
        }}
        models={MODELS}
        onAnswer={jest.fn()}
      />
    );
    const text = screen.getByTestId('model-clearance-review-requested');
    expect(text).toHaveTextContent('earlier message');
    expect(text).not.toHaveTextContent('back in the box');
    expect(screen.getByTestId('model-clearance-withdraw-review')).toBeInTheDocument();
  });
});
