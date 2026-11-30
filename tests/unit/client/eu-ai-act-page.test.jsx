// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Admin → EU AI Act (#3329): traffic lights as icon plus word, fix links, the
 * text watermark card (detection routes, self-test, thresholds; iHub holds no
 * watermark key, so there is nothing to manage), the acknowledgement counts with
 * the shared actions, and verification wording that never over-claims.
 *
 * Only the API modules and the translation hook are stubbed.
 */
import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const mockApi = {
  fetchWatermarkDetectors: jest.fn(),
  testWatermarkDetector: jest.fn(),
  runWatermarkSelfTest: jest.fn(),
  verifyText: jest.fn(),
  verifyFile: jest.fn(),
  fetchEuAiActStatus: jest.fn()
};
jest.mock('../../../client/src/api/euAiActAdminApi', () => ({
  __esModule: true,
  fetchWatermarkDetectors: (...a) => mockApi.fetchWatermarkDetectors(...a),
  testWatermarkDetector: (...a) => mockApi.testWatermarkDetector(...a),
  runWatermarkSelfTest: (...a) => mockApi.runWatermarkSelfTest(...a),
  verifyText: (...a) => mockApi.verifyText(...a),
  verifyFile: (...a) => mockApi.verifyFile(...a),
  fetchEuAiActStatus: (...a) => mockApi.fetchEuAiActStatus(...a)
}));
const mockAdminCall = jest.fn();
jest.mock('../../../client/src/api/adminApi', () => ({
  __esModule: true,
  makeAdminApiCall: (...a) => mockAdminCall(...a),
  getAdminApiErrorMessage: err => err?.response?.data?.detail || err?.message || 'error'
}));

const t = (key, fallback, options) => {
  const template = typeof fallback === 'string' ? fallback : key;
  const vars = (typeof fallback === 'object' ? fallback : options) || {};
  return template.replace(/\{\{(\w+)\}\}/g, (match, name) =>
    name in vars ? String(vars[name]) : match
  );
};
jest.mock('react-i18next', () => ({
  __esModule: true,
  useTranslation: () => ({ t, i18n: { language: 'en' } })
}));

jest.mock('../../../client/src/shared/components/Icon', () => ({
  __esModule: true,
  default: ({ name }) => <span data-testid="icon" data-name={name} />
}));

import CheckStatus from '../../../client/src/features/admin/components/euAiAct/CheckStatus';
import ConfigCheckCard from '../../../client/src/features/admin/components/euAiAct/ConfigCheckCard';
import TextWatermarkCard from '../../../client/src/features/admin/components/euAiAct/TextWatermarkCard';
import AcknowledgementsCard from '../../../client/src/features/admin/components/euAiAct/AcknowledgementsCard';
import VerificationCard from '../../../client/src/features/admin/components/euAiAct/VerificationCard';
import { summarizeVerification } from '../../../client/src/features/admin/components/euAiAct/verificationResult';

const BANNED = /not watermarked|human-written|authentic|no synthid/i;

const renderInRouter = ui => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  jest.clearAllMocks();
  // The settings forms of the watermark card read the platform block.
  mockAdminCall.mockResolvedValue({ data: { provenance: {} } });
  mockApi.fetchWatermarkDetectors.mockResolvedValue({ items: [] });
});

describe('CheckStatus', () => {
  test.each([
    ['ok', 'OK'],
    ['warn', 'Attention'],
    ['error', 'Failing'],
    ['off', 'Off']
  ])('%s shows the word %s, not only a colour', (level, word) => {
    render(<CheckStatus level={level} />);
    expect(screen.getByText(word)).toBeInTheDocument();
  });
});

describe('ConfigCheckCard', () => {
  const status = {
    generatedAt: '2026-11-11T09:00:00Z',
    summary: { level: 'error', counts: { ok: 1, warn: 1, error: 1 }, skippedDisabledModels: 2 },
    checks: [
      { id: 'a', level: 'ok', messageKey: 'k.a', message: 'All fine here.', params: {}, fix: null },
      {
        id: 'model.watermark.selftest',
        level: 'error',
        modelId: 'vl',
        messageKey: 'k.b',
        message: '{{model}}: the last self-test failed.',
        params: { model: 'Llama' },
        fix: { href: '/admin/eu-ai-act#text-watermark', labelKey: 'admin.euAiAct.fix.runSelfTest' }
      },
      {
        id: 'model.marking.text',
        level: 'warn',
        modelId: 'g',
        messageKey: 'k.c',
        message: 'Not marked.',
        params: {},
        fix: { href: '/admin/models/g', labelKey: 'admin.euAiAct.fix.openModel' }
      }
    ]
  };

  // The stubbed `t` returns the fallback ("Open") for the fix label keys.
  test('lists the worst first, with a fix link per row and the honesty note', () => {
    renderInRouter(<ConfigCheckCard status={status} onRecheck={jest.fn()} />);
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Failing');
    expect(rows[0]).toHaveTextContent('Llama: the last self-test failed.');
    expect(rows[2]).toHaveTextContent('OK');
    expect(screen.getByRole('link', { name: /Open: Not marked/ })).toHaveAttribute(
      'href',
      '/admin/models/g'
    );
    expect(screen.getByRole('link', { name: /Open: Llama: the last self-test/ })).toHaveAttribute(
      'href',
      '/admin/eu-ai-act#text-watermark'
    );
    expect(screen.getByText(/not "legally compliant"/)).toBeInTheDocument();
    expect(screen.getByText('1 failing')).toBeInTheDocument();
    expect(screen.getByText(/2 disabled models/)).toBeInTheDocument();
  });

  test('the re-check button asks for a refresh', () => {
    const onRecheck = jest.fn();
    renderInRouter(<ConfigCheckCard status={status} onRecheck={onRecheck} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(onRecheck).toHaveBeenCalledWith({ refresh: true });
  });

  test('shows an error with Retry when nothing loaded, and a loading label first', () => {
    const onRecheck = jest.fn();
    const { rerender } = renderInRouter(
      <ConfigCheckCard status={null} error="boom" onRecheck={onRecheck} />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRecheck).toHaveBeenCalled();
    rerender(
      <MemoryRouter>
        <ConfigCheckCard status={null} loading onRecheck={onRecheck} />
      </MemoryRouter>
    );
    expect(screen.getByText('Loading checks')).toBeInTheDocument();
  });

  test('all green says "All checks passed"', () => {
    renderInRouter(
      <ConfigCheckCard
        status={{ ...status, summary: { counts: { ok: 3, warn: 0, error: 0 } }, checks: [] }}
        onRecheck={jest.fn()}
      />
    );
    expect(screen.getByText('All checks passed')).toBeInTheDocument();
  });
});

describe('TextWatermarkCard', () => {
  const IMAGE = {
    modelId: 'vl',
    detectorApi: 'model',
    detectorUrl: 'https://vllm.example/watermark/v1/detect',
    sendsModelKey: true,
    urlPolicyOk: true
  };
  const GATEWAY = {
    modelId: 'gw-model',
    detectorApi: 'gateway',
    detectorUrl: 'https://gateway.example/v1/gateway/detections/text',
    sendsModelKey: true,
    urlPolicyOk: true
  };

  test('is the "Text watermark" card: detectors and thresholds, no keys and no gateway setting', async () => {
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Text watermark' })).toBeInTheDocument();
    for (const name of ['Detectors and self-test', 'Detection thresholds']) {
      expect(screen.getByRole('heading', { level: 3, name })).toBeInTheDocument();
    }
    expect(screen.queryByRole('heading', { name: 'Keys' })).not.toBeInTheDocument();
    expect(await screen.findByLabelText(/False-positive limit/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Detection endpoint/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Generate key|Reveal/ })).toBeNull();
    // Saving is the page's save bar, not a button per section.
    expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument();
    // Without a gateway route the thresholds need no note on what the gateway ignores.
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(await screen.findByText(/No model is marked "vLLM watermark"/)).toBeInTheDocument();
  });

  test('a load error of the detectors offers Retry', async () => {
    mockApi.fetchWatermarkDetectors.mockRejectedValueOnce(new Error('boom'));
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    expect(await screen.findByText('Could not load the detectors')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No model is marked/)).toBeInTheDocument();
    expect(mockApi.fetchWatermarkDetectors).toHaveBeenCalledTimes(2);
  });

  test('a load error of the detectors keeps the thresholds form', async () => {
    mockApi.fetchWatermarkDetectors.mockRejectedValueOnce(new Error('boom'));
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    expect(await screen.findByText('Could not load the detectors')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Detection thresholds' })).toBeInTheDocument();
  });

  test('each row shows its route: the model image or the Model Gateway its chat goes through', async () => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({ items: [IMAGE, GATEWAY] });
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    const imageRow = (await screen.findByRole('heading', { level: 4, name: 'vl' })).closest('li');
    expect(imageRow).toHaveTextContent('Model image (holds the keys)');
    expect(imageRow).toHaveTextContent(IMAGE.detectorUrl);
    expect(imageRow).toHaveTextContent("The model's API key");
    const gatewayRow = screen.getByRole('heading', { level: 4, name: 'gw-model' }).closest('li');
    expect(gatewayRow).toHaveTextContent('iFinder Model Gateway');
    expect(gatewayRow).toHaveTextContent(GATEWAY.detectorUrl);
    // A gateway route: the thresholds say which of their fields the gateway ignores.
    expect(await screen.findByRole('note')).toHaveTextContent(
      'the false-positive limit and the shortest text do not apply to them'
    );
  });

  test('a detector URL off the model host gets no API key, and the row says so', async () => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({
      items: [{ ...IMAGE, detectorUrl: 'https://detector.other/detect', sendsModelKey: false }]
    });
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    expect(
      await screen.findByText(/None: the model's API key goes only to the model URL's own host/)
    ).toBeInTheDocument();
  });

  test('the last self-test is shown; "stale" means the detection route changed', async () => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({ items: [IMAGE] });
    renderInRouter(
      <TextWatermarkCard
        statusModels={[{ modelId: 'vl', selfTest: { state: 'stale', at: '2026-11-01T00:00:00Z' } }]}
      />
    );
    expect(await screen.findByText(/Outdated \(detection route changed\)/)).toBeInTheDocument();
  });

  test('self-test: shows progress, then the diagnosis in words, and tells the page to refresh', async () => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({ items: [IMAGE] });
    let finish;
    mockApi.runWatermarkSelfTest.mockReturnValue(new Promise(resolve => (finish = resolve)));
    const onChanged = jest.fn();
    renderInRouter(<TextWatermarkCard statusModels={[]} onChanged={onChanged} />);
    await screen.findByText(IMAGE.detectorUrl);
    fireEvent.click(screen.getByRole('button', { name: /Run self-test/ }));
    expect(await screen.findByText(/Generating sample text/)).toBeInTheDocument();
    await act(async () => {
      finish({
        ok: true,
        diagnosis: 'watermark_found',
        matchedKeyLabel: 'spike',
        scoredTokens: 310
      });
    });
    expect(
      await screen.findByText(/found the watermark of the key spike \(310 tokens scored\)/)
    ).toBeInTheDocument();
    expect(screen.getByText('OK')).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
    expect(screen.getByText('Uses about 400 tokens.')).toBeInTheDocument();
  });

  test.each([
    ['model', /model image's detector found no watermark/],
    ['gateway', /iFinder Model Gateway found no watermark/]
  ])('self-test: "no watermark found" names the cause for a %s route', async (api, text) => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({
      items: [{ ...IMAGE, detectorApi: api }]
    });
    mockApi.runWatermarkSelfTest.mockResolvedValue({ ok: false, diagnosis: 'no_watermark_found' });
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    await screen.findByText(IMAGE.detectorUrl);
    fireEvent.click(screen.getByRole('button', { name: /Run self-test/ }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByText('Failing')).toBeInTheDocument();
    // iHub holds no key: no advice to update a key in vLLM.
    expect(screen.queryByText(/--watermark-config|key of this installation/)).toBeNull();
  });

  test("test connection: a rejected request names the model's API key", async () => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({ items: [IMAGE] });
    mockApi.testWatermarkDetector.mockResolvedValue({
      reachable: true,
      authenticated: false,
      contractValid: false,
      keySent: true,
      latencyMs: 12
    });
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    await screen.findByText(IMAGE.detectorUrl);
    fireEvent.click(screen.getByRole('button', { name: /Test connection/ }));
    expect(
      await screen.findByText("The detector rejected the model's API key.")
    ).toBeInTheDocument();
    expect(mockApi.testWatermarkDetector).toHaveBeenCalledWith('vl');
  });

  test('test connection: a detector on another host was sent no key, and says so', async () => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({
      items: [{ ...IMAGE, sendsModelKey: false }]
    });
    mockApi.testWatermarkDetector.mockResolvedValue({
      reachable: true,
      authenticated: false,
      contractValid: false,
      latencyMs: 12
    });
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    await screen.findByText(IMAGE.detectorUrl);
    fireEvent.click(screen.getByRole('button', { name: /Test connection/ }));
    expect(await screen.findByText(/only to the model URL's own host/)).toBeInTheDocument();
    expect(screen.queryByText("The detector rejected the model's API key.")).toBeNull();
  });

  test('test connection: a model with no API key sent none, and says so', async () => {
    mockApi.fetchWatermarkDetectors.mockResolvedValue({ items: [IMAGE] });
    mockApi.testWatermarkDetector.mockResolvedValue({
      reachable: true,
      authenticated: false,
      contractValid: false,
      keySent: false,
      latencyMs: 12
    });
    renderInRouter(<TextWatermarkCard statusModels={[]} />);
    await screen.findByText(IMAGE.detectorUrl);
    fireEvent.click(screen.getByRole('button', { name: /Test connection/ }));
    expect(await screen.findByText(/the model has no API key to send/)).toBeInTheDocument();
    expect(screen.queryByText("The detector rejected the model's API key.")).toBeNull();
  });
});

describe('AcknowledgementsCard', () => {
  beforeEach(() => {
    mockAdminCall.mockImplementation(async url => {
      if (url === '/admin/configs/platform') {
        return {
          data: { aiAcknowledgement: { enabled: true, enforce: true, requiredVersion: 3 } }
        };
      }
      return { data: { requiredVersion: 4 } };
    });
  });

  test('counts, mode and the shared actions (request again confirms, then calls the endpoint)', async () => {
    const onChanged = jest.fn();
    renderInRouter(
      <AcknowledgementsCard
        acknowledgements={{
          enabled: true,
          enforced: true,
          requiredVersion: 3,
          counts: { acknowledged: 41, pending: 9, total: 50 }
        }}
        onChanged={onChanged}
      />
    );
    expect(screen.getByText('41')).toBeInTheDocument();
    expect(screen.getByText('9')).toBeInTheDocument();
    expect(screen.getByText('50')).toBeInTheDocument();
    expect(screen.getByText(/Enforced, version 3/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open users list' })).toHaveAttribute(
      'href',
      '/admin/users'
    );
    await waitFor(() => expect(mockAdminCall).toHaveBeenCalledWith('/admin/configs/platform'));
    fireEvent.click(await screen.findByRole('button', { name: /AI acknowledgements/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Request again' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ask everyone again' }));
    await waitFor(() =>
      expect(mockAdminCall).toHaveBeenCalledWith(
        '/admin/eu-ai-act/acknowledgements/_request-again',
        {
          method: 'POST'
        }
      )
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  test('switched off: an empty state with a link, no actions', () => {
    renderInRouter(
      <AcknowledgementsCard
        acknowledgements={{
          enabled: false,
          enforced: false,
          requiredVersion: 1,
          counts: { acknowledged: 0, pending: 0, total: 0 }
        }}
      />
    );
    expect(screen.getByText('Acknowledgement is switched off')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /AI acknowledgements/ })).toBeNull();
  });
});

describe('verification wording', () => {
  test('a text with a record is a match; a miss is not proof; too short and unavailable are no conclusion', () => {
    expect(
      summarizeVerification({ found: true, records: [{ created_at: '2026-01-01T00:00:00Z' }] })
        .headline
    ).toBe('match');
    expect(
      summarizeVerification({ found: false, watermark: { status: 'not_detected' } }).headline
    ).toBe('none');
    expect(
      summarizeVerification({ found: false, watermark: { status: 'too_short' } }).headline
    ).toBe('inconclusive');
    expect(
      summarizeVerification({ found: false, watermark: { status: 'unavailable' } }).headline
    ).toBe('inconclusive');
    expect(
      summarizeVerification({ found: false, watermark: { status: 'detected', keyId: 'k' } })
        .headline
    ).toBe('match');
  });

  test('the watermark row names the route (model or gateway) and the key file, never an iHub key', () => {
    const row = result => summarizeVerification(result).rows.find(r => r.id === 'watermark');
    expect(row({ found: false, watermark: { status: 'not_detected' } }).source).toBe('model');
    expect(
      row({ found: false, watermark: { status: 'not_detected', gateway: { verdict: 'X' } } }).source
    ).toBe('gateway');
    const detected = row({
      found: false,
      watermark: { status: 'detected', source: 'model', keyLabel: 'spike' }
    });
    expect(detected).toMatchObject({ source: 'model', keyLabel: 'spike' });
    expect(detected).not.toHaveProperty('keysChecked');
  });

  test('media: C2PA present, absent, unreadable; SynthID is declared, never detected', () => {
    const base = { found: false, kind: 'image', contentHash: { alg: 'sha256', value: 'x' } };
    expect(
      summarizeVerification({ ...base, c2pa: { present: true, status: 'present', valid: true } })
        .headline
    ).toBe('match');
    expect(
      summarizeVerification({ ...base, c2pa: { present: false, status: 'absent' } }).headline
    ).toBe('none');
    expect(
      summarizeVerification({ ...base, c2pa: { present: false, status: 'unreadable' } }).headline
    ).toBe('inconclusive');
    const rows = summarizeVerification({
      ...base,
      c2pa: null,
      synthid: 'declared-not-detectable'
    }).rows;
    expect(rows.find(row => row.id === 'synthid').status).toBe('info');
  });
});

describe('VerificationCard', () => {
  test('the button is disabled with a reason until there is input', () => {
    render(<VerificationCard />);
    const button = screen.getByRole('button', { name: 'Check' });
    expect(button).toBeDisabled();
    expect(screen.getByText('Paste a text first.')).toBeInTheDocument();
    expect(button).toHaveAttribute('aria-describedby', 'verify-disabled-reason');
  });

  test('text: too short is "Too short to tell", never "not watermarked"', async () => {
    mockApi.verifyText.mockResolvedValue({
      found: false,
      normalization: 'nfc-trim',
      watermark: { status: 'too_short', scoredTokens: 12 }
    });
    const { container } = render(<VerificationCard />);
    fireEvent.change(screen.getByLabelText('Text to check'), { target: { value: 'short text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Too short to tell')).toBeInTheDocument();
    expect(screen.getByText('No conclusion possible.')).toBeInTheDocument();
    expect(screen.getByText(/Only 12 tokens could be scored/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(BANNED);
    expect(mockApi.verifyText).toHaveBeenCalledWith('short text');
  });

  test('text: not detected says it is not proof; detected shows the key file', async () => {
    mockApi.verifyText.mockResolvedValueOnce({
      found: false,
      watermark: { status: 'not_detected', source: 'model' }
    });
    const { container } = render(<VerificationCard />);
    fireEvent.change(screen.getByLabelText('Text to check'), { target: { value: 'some text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Not detected')).toBeInTheDocument();
    expect(
      screen.getByText(/This is not proof that the content is not AI-generated/)
    ).toBeInTheDocument();
    expect(screen.getByText(/does not show that the text is not AI-generated/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(BANNED);

    mockApi.verifyText.mockResolvedValueOnce({
      found: false,
      watermark: {
        status: 'detected',
        source: 'model',
        keyLabel: 'spike',
        pValue: 1e-9,
        scoredTokens: 300
      }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Match found: see details.')).toBeInTheDocument();
    expect(screen.getByText(/Key file: spike/)).toBeInTheDocument();
  });

  test('text: a gateway verdict says the gateway checked with all its detectors', async () => {
    const gateway = { verdict: 'DETECTED', alpha: 0.01, gatewayVersion: '6.10.0' };
    mockApi.verifyText.mockResolvedValueOnce({
      found: false,
      watermark: {
        status: 'detected',
        keyLabel: 'spike',
        pValue: 2e-9,
        scoredTokens: 330,
        checksMade: 2,
        gateway
      }
    });
    render(<VerificationCard />);
    fireEvent.change(screen.getByLabelText('Text to check'), { target: { value: 'some text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(/detected by the iFinder Model Gateway/)).toBeInTheDocument();
    expect(screen.getByText(/Key file: spike/)).toBeInTheDocument();
    expect(
      screen.getByText(/consistent with the watermark of one of their models/)
    ).toBeInTheDocument();

    mockApi.verifyText.mockResolvedValueOnce({
      found: false,
      watermark: {
        status: 'not_detected',
        checksMade: 2,
        gateway: { ...gateway, verdict: 'NOT_DETECTED' }
      }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(
      await screen.findByText(/No watermark detected by the detectors of the iFinder Model Gateway/)
    ).toBeInTheDocument();
  });

  test('text: a model image names the key file, not a key of this installation', async () => {
    mockApi.verifyText.mockResolvedValueOnce({
      found: false,
      watermark: { status: 'not_detected', checksMade: 2 }
    });
    render(<VerificationCard />);
    fireEvent.change(screen.getByLabelText('Text to check'), { target: { value: 'some text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(
      await screen.findByText(/No watermark detected by the model images/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/keys held by this installation/)).not.toBeInTheDocument();

    mockApi.verifyText.mockResolvedValueOnce({
      found: false,
      watermark: { status: 'detected', keyLabel: 'spike', pValue: 6e-5, scoredTokens: 330 }
    });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(
      await screen.findByText(/detected by the model image\. Key file: spike/)
    ).toBeInTheDocument();
  });

  test('text: the server names the deciding route; the gateway wins over the field guess', async () => {
    mockApi.verifyText.mockResolvedValueOnce({
      found: false,
      watermark: {
        status: 'detected',
        source: 'gateway',
        keyLabel: 'spike',
        pValue: 6e-5,
        scoredTokens: 330
      }
    });
    render(<VerificationCard />);
    fireEvent.change(screen.getByLabelText('Text to check'), { target: { value: 'some text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(
      await screen.findByText(/detected by the iFinder Model Gateway\. Key file: spike/)
    ).toBeInTheDocument();
  });

  test('text: a found record is "Found" with the model and date', async () => {
    mockApi.verifyText.mockResolvedValue({
      found: true,
      records: [{ created_at: '2026-11-01T10:00:00Z', model: { id: 'llama' } }]
    });
    render(<VerificationCard />);
    fireEvent.change(screen.getByLabelText('Text to check'), { target: { value: 'exact' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText('Found')).toBeInTheDocument();
    expect(screen.getByText(/\(llama\)/)).toBeInTheDocument();
  });

  test('text: a found record is shown in full, field by field and as JSON', async () => {
    const record = {
      spec: 'intrafind-provenance/1.0',
      ai_generated: true,
      generator: { product: 'iHub Apps', version: '5.7.0', installation_id: 'inst_abc' },
      model: { id: 'gpt-x', watermark: { by: 'none', applied: false } },
      output_id: '01JC8M2T6V0Q4W7R9XK3B5N1ZD',
      created_at: '2026-11-01T10:00:00Z',
      content_hash: { alg: 'sha-256', normalization: 'nfc-trim', value: 'f'.repeat(64) }
    };
    mockApi.verifyText.mockResolvedValue({ found: true, records: [record] });
    render(<VerificationCard />);
    fireEvent.change(screen.getByLabelText('Text to check'), { target: { value: 'exact' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    const details = await screen.findByTestId('provenance-record');
    expect(screen.getByText('Provenance record')).toBeInTheDocument();
    expect(details).toHaveTextContent('01JC8M2T6V0Q4W7R9XK3B5N1ZD');
    expect(details).toHaveTextContent('gpt-x');
    expect(details).toHaveTextContent('iHub Apps 5.7.0');
    expect(details).toHaveTextContent('inst_abc');
    expect(details).toHaveTextContent('f'.repeat(64));
    expect(JSON.parse(screen.getByTestId('provenance-record-json').textContent)).toEqual(record);
  });

  test('file: a found image record shows the C2PA signer, claim generator and signing time', async () => {
    mockApi.verifyFile.mockResolvedValue({
      found: true,
      kind: 'image',
      contentHash: { alg: 'sha-256', value: 'ab' },
      records: [
        {
          output_id: 'OUT1',
          kind: 'image',
          model: {
            id: 'gemini-image',
            watermark: { by: 'provider', scheme: 'synthid', applied: true }
          },
          content_hash: {
            alg: 'sha-256',
            normalization: 'none',
            value: 'ab',
            mime_type: 'image/png'
          },
          provider_marking: {
            c2pa: {
              present: true,
              status: 'present',
              valid: true,
              issuer: 'Google LLC',
              claimGenerator: 'Imagen',
              signedAt: '2026-11-11T09:00:01Z',
              trust: 'not-evaluated'
            },
            xmp: { digitalSourceType: null },
            declared: 'synthid'
          }
        }
      ],
      c2pa: {
        present: true,
        status: 'present',
        valid: true,
        issuer: 'Google LLC',
        claimGenerator: 'Imagen',
        signedAt: '2026-11-11T09:00:01Z'
      }
    });
    const { container } = render(<VerificationCard />);
    fireEvent.click(screen.getByLabelText('Image or audio file'));
    const file = new File(['png'], 'a.png', { type: 'image/png' });
    fireEvent.change(document.getElementById('verify-file'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    const details = await screen.findByTestId('provenance-record');
    expect(screen.getByText(/Made with: Imagen\./)).toBeInTheDocument();
    expect(details).toHaveTextContent('Google LLC');
    expect(details).toHaveTextContent('Imagen');
    expect(details).toHaveTextContent('synthid');
    // The kind is translated, not the stored `image`.
    expect(details).toHaveTextContent('KindImage');
    expect(details).toHaveTextContent('(trust not evaluated)');
    expect(container.textContent).not.toMatch(BANNED);
  });

  test('file: sends the file with its kind and shows C2PA as "valid (trust not evaluated)"', async () => {
    mockApi.verifyFile.mockResolvedValue({
      found: false,
      kind: 'image',
      contentHash: { alg: 'sha256', value: 'ab' },
      c2pa: {
        present: true,
        status: 'present',
        valid: true,
        issuer: 'OpenAI',
        digitalSourceType: 'trainedAlgorithmicMedia'
      },
      synthid: 'declared-not-detectable',
      caveats: ['The signer is not checked against a trust list.']
    });
    const { container } = render(<VerificationCard />);
    fireEvent.click(screen.getByLabelText('Image or audio file'));
    const file = new File(['png'], 'a.png', { type: 'image/png' });
    fireEvent.change(document.getElementById('verify-file'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByText(/valid \(trust not evaluated\)/)).toBeInTheDocument();
    expect(screen.getByText('declared, not detectable')).toBeInTheDocument();
    expect(screen.getByText(/The signer is not checked/)).toBeInTheDocument();
    expect(mockApi.verifyFile).toHaveBeenCalledWith(file, 'image');
    expect(container.textContent).not.toMatch(BANNED);
  });

  test('file: too large is refused before upload, an API error keeps the input', async () => {
    render(<VerificationCard maxFileBytes={10} />);
    fireEvent.click(screen.getByLabelText('Image or audio file'));
    const big = new File(['x'.repeat(100)], 'big.png', { type: 'image/png' });
    fireEvent.change(document.getElementById('verify-file'), { target: { files: [big] } });
    expect(screen.getByRole('alert')).toHaveTextContent('larger than');
    expect(mockApi.verifyFile).not.toHaveBeenCalled();
  });

  test('an API error is shown and the text stays', async () => {
    mockApi.verifyText.mockRejectedValue({ response: { data: { detail: 'Too many requests' } } });
    render(<VerificationCard />);
    const area = screen.getByLabelText('Text to check');
    fireEvent.change(area, { target: { value: 'keep me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
    expect(area).toHaveValue('keep me');
  });
});
