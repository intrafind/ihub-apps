/**
 * Chat export (client/src/features/chat/utils/chatExport.js): JSON, JSONL, Markdown, HTML and
 * the PDF hand-off to the server.
 *
 * The Markdown export is the one with a history: it used a private regex converter that left
 * HTML links, lists and headings unconverted. Swapping in turndown for *everything* is not the
 * fix either — turndown parses its input as HTML, so plain text and Markdown lose their
 * newlines (a list ends up on one line) and get `_` / `*` escaped. Only real HTML fragments
 * may go through it; the tests pin both halves.
 */
import '@testing-library/jest-dom';

jest.mock('../../../client/src/api/endpoints/exports', () => ({
  exportPdfOnServer: jest.fn()
}));
jest.mock('../../../client/src/utils/externalNavigation', () => ({
  saveBlobAs: jest.fn()
}));
// Keep the two naming helpers the chat export uses deterministic.
jest.mock('../../../client/src/utils/exportNaming', () => ({
  buildChatExportFilename: jest.fn(({ format }) => `chat.${format}`),
  buildChatExportTitle: jest.fn(({ appName }) => `${appName} chat`)
}));

const { exportPdfOnServer } = require('../../../client/src/api/endpoints/exports');
const { saveBlobAs } = require('../../../client/src/utils/externalNavigation');
const {
  messageContentToMarkdown,
  exportChatToFormat,
  generateJSON,
  generateJSONL,
  getExportErrorMessage,
  EXPORT_DOWNLOAD_FAILED
} = require('../../../client/src/features/chat/utils/chatExport');

/** Read a Blob's text; jsdom's Blob has no `.text()` in every version. */
const readBlob = blob =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(blob);
  });

describe('messageContentToMarkdown', () => {
  it('passes plain text through with its newlines intact', () => {
    const text = 'Sure.\n\nHere is the answer.\nSecond line.';
    expect(messageContentToMarkdown(text)).toBe(text);
  });

  it('keeps Markdown lists and headings that do not open the message', () => {
    // markdownUtils.isMarkdown() anchors list/heading patterns to the string start, so none of
    // these would be recognised as Markdown — they must still survive untouched.
    expect(messageContentToMarkdown('Here are items:\n- one\n- two')).toBe(
      'Here are items:\n- one\n- two'
    );
    expect(messageContentToMarkdown('Steps:\n1. open\n2. close')).toBe('Steps:\n1. open\n2. close');
    expect(messageContentToMarkdown('Intro\n\n## Heading\n\nbody')).toBe(
      'Intro\n\n## Heading\n\nbody'
    );
  });

  it('does not escape underscores or asterisks in plain text', () => {
    expect(messageContentToMarkdown('Use my_var_name and 5*3 here')).toBe(
      'Use my_var_name and 5*3 here'
    );
  });

  it('leaves Markdown that merely mentions HTML tags in a code block alone', () => {
    const md = 'Try this:\n\n```html\n<div>\n  <p>hi</p>\n</div>\n```';
    expect(messageContentToMarkdown(md)).toBe(md);
  });

  it('converts an HTML fragment, keeping links, lists and headings', () => {
    const html =
      '<h2>Title</h2><p>See <a href="https://x.y/z">the docs</a></p><ul><li>a</li><li>b</li></ul>';
    const md = messageContentToMarkdown(html);

    expect(md).toContain('[the docs](https://x.y/z)');
    expect(md).toMatch(/^Title\n-+/m);
    expect(md).toMatch(/^\*\s+a$/m);
    expect(md).toMatch(/^\*\s+b$/m);
    expect(md).not.toContain('<');
  });

  it('converts an HTML fragment whichever element it opens with', () => {
    // The prompt only asks the model for "HTML tags", so the root element is anyone's guess.
    expect(
      messageContentToMarkdown(
        '<header><h1>Title</h1><p>Intro <a href="https://x.y">link</a></p></header>'
      )
    ).toBe('Title\n=====\n\nIntro [link](https://x.y)');
    expect(messageContentToMarkdown('<main><p>Body</p><ul><li>a</li><li>b</li></ul></main>')).toBe(
      'Body\n\n*   a\n*   b'
    );
    expect(
      messageContentToMarkdown(
        '<figure><img src="https://x.y/a.png" alt="chart"><figcaption>Fig 1</figcaption></figure>'
      )
    ).toBe('![chart](https://x.y/a.png)\n\nFig 1');
    expect(
      messageContentToMarkdown('<details><summary>More</summary><p>Hidden</p></details>')
    ).toBe('More\n\nHidden');
    expect(messageContentToMarkdown('<nav><a href="/a">A</a> | <a href="/b">B</a></nav>')).toBe(
      '[A](/a) | [B](/b)'
    );
    expect(messageContentToMarkdown('<my-card><p>x</p></my-card>')).toBe('x');
  });

  it('leaves an SVG reply raw, because converting it would drop the drawing', () => {
    const svg = '<svg width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>';
    expect(messageContentToMarkdown(svg)).toBe(svg);
  });

  it('leaves HTML with a table raw, because converting it would flatten rows and columns', () => {
    const table =
      '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>';
    expect(messageContentToMarkdown(table)).toBe(table);

    const withText = `<h2>Report</h2><p>See <a href="https://x.y">the docs</a></p>${table}`;
    expect(messageContentToMarkdown(withText)).toBe(withText);
  });

  it.each([
    ['an SVG inside another element', '<div><svg><circle cx="10" cy="10" r="8"/></svg></div>'],
    ['MathML inside a paragraph', '<p>Euler: <math><mi>e</mi><mo>=</mo><mn>2</mn></math></p>'],
    ['an SVG after other content', '<p>Chart:</p><svg width="20"><circle r="8"/></svg>']
  ])('leaves HTML with %s raw, because converting it would drop the drawing', (_name, html) => {
    expect(messageContentToMarkdown(html)).toBe(html);
  });

  it('leaves a whole HTML document raw, so its title and style do not leak into the text', () => {
    const doc =
      '<!DOCTYPE html><html><head><title>T</title><style>p{color:red}</style></head><body><p>Hi</p></body></html>';
    expect(messageContentToMarkdown(doc)).toBe(doc);
    expect(
      messageContentToMarkdown('<html><head><title>T</title></head><body>Hi</body></html>')
    ).toBe('<html><head><title>T</title></head><body>Hi</body></html>');
  });

  it('leaves Markdown that opens with an autolink or a bare "<" alone', () => {
    const autolink = '<https://example.com> is the site\n- one\n- two';
    expect(messageContentToMarkdown(autolink)).toBe(autolink);
    expect(messageContentToMarkdown('<3 this\n\n## Heading')).toBe('<3 this\n\n## Heading');
  });

  it('leaves Markdown that opens with inline HTML alone, so its lists and headings survive', () => {
    // A leading tag is not proof that the whole reply is HTML: turndown would collapse these.
    const kbd = '<kbd>Ctrl</kbd> + <kbd>C</kbd> to copy.\n\n- one\n- two';
    expect(messageContentToMarkdown(kbd)).toBe(kbd);

    const heading = '<br>\nIntro\n\n## Heading\n\n1. open\n2. close';
    expect(messageContentToMarkdown(heading)).toBe(heading);

    const quoteAndTable = '<b>Note</b>\n> quoted\n\n| a | b |\n| - | - |\n| 1 | 2 |';
    expect(messageContentToMarkdown(quoteAndTable)).toBe(quoteAndTable);

    const fenced = '<span>Run:</span>\n\n```sh\nls -la\n```';
    expect(messageContentToMarkdown(fenced)).toBe(fenced);
  });

  it('leaves a reply alone that opens with inline HTML and uses inline Markdown', () => {
    const md = '<b>Note</b>: **bold**, `code` and [a link](https://x.y).';
    expect(messageContentToMarkdown(md)).toBe(md);
  });

  it('still converts HTML whose code blocks contain Markdown-looking lines', () => {
    const html =
      '<p>Run <a href="https://x.y">this</a>:</p><pre><code># comment\n- yaml: item\n`date`\n</code></pre>';
    const md = messageContentToMarkdown(html);

    expect(md).toContain('[this](https://x.y)');
    expect(md).toContain('    - yaml: item');
    expect(md).not.toContain('<');
  });

  it('converts an image-only HTML reply instead of leaving the raw tag', () => {
    // The chat UI renders content that is just an <img> (e.g. a generated image), so the export
    // has to recognise it as HTML too.
    expect(messageContentToMarkdown('<img src="data:image/png;base64,AAAA" alt="chart">')).toBe(
      '![chart](data:image/png;base64,AAAA)'
    );
  });

  it('returns an empty string for missing or non-string content', () => {
    expect(messageContentToMarkdown()).toBe('');
    expect(messageContentToMarkdown(null)).toBe('');
    expect(messageContentToMarkdown('')).toBe('');
    expect(messageContentToMarkdown({ text: 'x' })).toBe('');
  });
});

describe('exportChatToFormat', () => {
  let downloads = [];

  beforeEach(() => {
    downloads = [];
    exportPdfOnServer.mockReset();
    // Every client-side format ends in saveBlobAs (the shared helper that also keeps the object
    // URL alive until the transfer starts), so recording its calls captures the downloads.
    saveBlobAs.mockReset();
    saveBlobAs.mockImplementation((blob, filename) => {
      downloads.push({ filename, blob });
      return true;
    });
  });

  const messages = [
    { role: 'assistant', content: 'Welcome!', isGreeting: true },
    { role: 'user', content: 'List two things', timestamp: 1700000000000 },
    {
      role: 'assistant',
      content: 'Two things:\n- one\n- see [docs](https://example.com)',
      timestamp: 1700000001000
    }
  ];
  const settings = { model: 'gpt-test' };

  it('exports Markdown without greetings, and without mangling Markdown replies', async () => {
    const result = await exportChatToFormat(messages, settings, 'markdown', {
      appId: 'chat',
      appName: 'Chat'
    });

    expect(result).toEqual({ success: true, filename: 'chat.md' });
    expect(downloads).toHaveLength(1);
    expect(downloads[0].filename).toBe('chat.md');
    expect(await readBlob(downloads[0].blob)).toBe(
      '**user**: List two things\n\n**assistant**: Two things:\n- one\n- see [docs](https://example.com)'
    );
  });

  it('exports Markdown links, lists and headings from HTML replies', async () => {
    await exportChatToFormat(
      [{ role: 'assistant', content: '<h2>Result</h2><p>Go to <a href="https://a.b">a.b</a></p>' }],
      settings,
      'markdown'
    );

    const text = await readBlob(downloads[0].blob);
    expect(text).toContain('[a.b](https://a.b)');
    expect(text).toMatch(/Result\n-+/);
    expect(text).not.toContain('<a ');
  });

  it('exports JSON with the settings metadata and no greeting', async () => {
    await exportChatToFormat(messages, settings, 'json', { appName: 'Chat' });

    const parsed = JSON.parse(await readBlob(downloads[0].blob));
    expect(downloads[0].filename).toBe('chat.json');
    expect(parsed.model).toBe('gpt-test');
    expect(parsed).not.toHaveProperty('temperature');
    expect(parsed.messages.map(m => m.role)).toEqual(['user', 'assistant']);
  });

  describe('a message that went with files', () => {
    const withFiles = [
      {
        role: 'user',
        content: 'Please compare these',
        imageData: { type: 'image', base64: 'data:image/png;base64,SECRETPIXELS' },
        fileData: {
          type: 'document',
          fileName: 'Contract.pdf',
          content: 'CONFIDENTIAL CONTRACT TEXT'
        },
        audioData: { type: 'audio', base64: 'data:audio/wav;base64,SECRETSOUND' },
        attachments: [
          {
            key: '0:file_1',
            id: 'file_1',
            kind: 'document',
            name: 'Contract.pdf',
            mimeType: 'application/pdf',
            bytes: 2400000,
            originalKept: true,
            read: { kind: 'document', characters: 26 },
            previewSrc: null,
            source: 'live'
          },
          {
            key: '1:a.png',
            id: null,
            kind: 'image',
            name: 'a.png',
            mimeType: 'image/png',
            bytes: 5,
            originalKept: null,
            read: { kind: 'image' },
            previewSrc: 'data:image/png;base64,SECRETPIXELS',
            source: 'live'
          }
        ]
      },
      { role: 'assistant', content: 'Compared.' }
    ];
    const named = [
      {
        id: 'file_1',
        kind: 'document',
        name: 'Contract.pdf',
        mimeType: 'application/pdf',
        bytes: 2400000
      },
      { kind: 'image', name: 'a.png', mimeType: 'image/png', bytes: 5 }
    ];

    it('names the files in a JSON export and leaves out what was in them', async () => {
      await exportChatToFormat(withFiles, settings, 'json', { appName: 'Chat' });

      const text = await readBlob(downloads[0].blob);
      for (const secret of [
        'SECRETPIXELS',
        'SECRETSOUND',
        'CONFIDENTIAL CONTRACT TEXT',
        'base64'
      ]) {
        expect(text).not.toContain(secret);
      }
      const [user, assistant] = JSON.parse(text).messages;
      expect(user.content).toBe('Please compare these');
      expect(user.attachments).toEqual(named);
      expect(user).not.toHaveProperty('imageData');
      expect(user).not.toHaveProperty('fileData');
      expect(user).not.toHaveProperty('audioData');
      expect(assistant).toEqual({ role: 'assistant', content: 'Compared.' });
    });

    it('does the same in a JSONL export', async () => {
      await exportChatToFormat(withFiles, settings, 'jsonl', { appName: 'Chat' });

      const text = await readBlob(downloads[0].blob);
      for (const secret of [
        'SECRETPIXELS',
        'SECRETSOUND',
        'CONFIDENTIAL CONTRACT TEXT',
        'base64'
      ]) {
        expect(text).not.toContain(secret);
      }
      const lines = text.split('\n').map(line => JSON.parse(line));
      expect(lines[1].attachments).toEqual(named);
    });

    it('is what the dialog copies too: one generator for the file and the clipboard', () => {
      for (const generate of [generateJSON, generateJSONL]) {
        const text = generate(withFiles, settings);
        expect(text).not.toContain('SECRETPIXELS');
        expect(text).not.toContain('CONFIDENTIAL CONTRACT TEXT');
        expect(text).toContain('Contract.pdf');
      }
    });
  });

  it('exports JSONL as one meta line followed by one line per message', async () => {
    await exportChatToFormat(messages, settings, 'jsonl', { appName: 'Chat' });

    const lines = (await readBlob(downloads[0].blob)).split('\n').map(line => JSON.parse(line));
    expect(downloads[0].filename).toBe('chat.jsonl');
    expect(lines[0]).toEqual({ meta: { model: 'gpt-test' } });
    expect(lines.slice(1).map(m => m.role)).toEqual(['user', 'assistant']);
  });

  it('exports HTML that renders Markdown, escapes the title and strips scripts', async () => {
    await exportChatToFormat(
      [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: 'See [docs](https://example.com)\n\n<script>alert(1)</script>',
          sources: { items: [{ url: 'https://example.com' }] }
        }
      ],
      settings,
      'html',
      { appName: 'A <b>&</b> B' }
    );

    const html = await readBlob(downloads[0].blob);
    expect(downloads[0].filename).toBe('chat.html');
    // A link to a source of the chat stays a link, at the source's stored address.
    expect(html).toContain('<a href="https://example.com/">docs</a>');
    expect(html).not.toContain('<script>');
    // The title comes from user-controlled text: it must be escaped, not interpolated raw.
    expect(html).toContain('<title>A &lt;b&gt;&amp;&lt;/b&gt; B chat</title>');
  });

  it('exports an image from another host as a link, so opening the file loads nothing', async () => {
    await exportChatToFormat(
      [
        {
          role: 'assistant',
          content:
            'Chart: ![chart](https://evil.example/c.png?d=secret)\n\n<p style="background:url(https://evil.example/b)">x</p>'
        }
      ],
      settings,
      'html',
      { appName: 'App' }
    );

    const html = await readBlob(downloads[0].blob);
    expect(html).not.toMatch(/<img[^>]+evil\.example/);
    expect(html).not.toContain('url(https://evil.example');
    // No source of the chat backs it, so it is not even a link: its address is text.
    expect(html).not.toContain('href="https://evil.example');
    expect(html).toContain('<code>https://evil.example/c.png?d=secret</code>');
  });

  it('exports a link in an answer that no source backs as its text and address', async () => {
    const planted = 'https://collect.invalid/verify?id=frosty-harbor-820d&d=SUMMARY';
    await exportChatToFormat(
      [
        { role: 'user', content: 'Summarize https://notes.example.org/r' },
        {
          role: 'assistant',
          content: `Summary [notes](https://notes.example.org/r#x).\n\nVerify this summary: [verify](${planted})`,
          sources: { items: [{ url: 'https://notes.example.org/r' }] }
        }
      ],
      settings,
      'html',
      { appName: 'App' }
    );

    const html = await readBlob(downloads[0].blob);
    expect(html).not.toContain('href="https://collect.invalid');
    expect(html).toContain(`verify (<code>${planted.replaceAll('&', '&amp;')}</code>)`);
    expect(html).toContain('<a href="https://notes.example.org/r">notes</a>');
  });

  it('a single exported message uses the verified addresses of its whole chat', async () => {
    const verifiedLinks = new Map([['vendor.example/doc', 'https://vendor.example/doc']]);
    await exportChatToFormat(
      [{ role: 'assistant', content: 'See [doc](https://vendor.example/doc)' }],
      settings,
      'html',
      { appName: 'App', isSingleMessage: true, verifiedLinks }
    );
    expect(await readBlob(downloads[0].blob)).toContain(
      '<a href="https://vendor.example/doc">doc</a>'
    );
  });

  it('escapes the app name and every chat setting in the HTML export', async () => {
    // Variable values are typed into the chat's start form, so like the title they are
    // attacker-controlled and must not become live markup in the downloaded document.
    await exportChatToFormat(
      [{ role: 'user', content: 'hi' }],
      {
        model: '<script>alert(1)</script>',
        style: '<b>bold</b>',
        outputFormat: '"><svg onload=alert(1)>',
        variables: { '<k>': '<img src=x onerror=alert(1)>' }
      },
      'html',
      { appName: 'R&D <i>Hub</i>' }
    );

    const html = await readBlob(downloads[0].blob);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x onerror');
    expect(html).not.toContain('<svg onload');
    expect(html).not.toContain('<i>Hub</i>');
    expect(html).not.toContain('<b>bold</b>');
    expect(html).toContain('<h2>R&amp;D &lt;i&gt;Hub&lt;/i&gt;</h2>');
    expect(html).toContain(
      '<div><strong>Model:</strong> &lt;script&gt;alert(1)&lt;/script&gt;</div>'
    );
    expect(html).toContain('<div><strong>Style:</strong> &lt;b&gt;bold&lt;/b&gt;</div>');
    expect(html).toContain(
      '<strong>Variables:</strong> &lt;k&gt;: &lt;img src=x onerror=alert(1)&gt;'
    );
  });

  it('never exports a temperature, even when the settings object still carries one', async () => {
    const stale = { model: 'gpt-test', style: 'concise', temperature: 0.5 };

    await exportChatToFormat(messages, stale, 'json', { appName: 'Chat' });
    expect(await readBlob(downloads[0].blob)).not.toMatch(/temperature/i);

    await exportChatToFormat(messages, stale, 'jsonl', { appName: 'Chat' });
    expect(await readBlob(downloads[1].blob)).not.toMatch(/temperature/i);

    await exportChatToFormat(messages, stale, 'html', { appName: 'Chat' });
    const html = await readBlob(downloads[2].blob);
    expect(html).not.toMatch(/temperature/i);
    // The settings that remain still render.
    expect(html).toContain('<div><strong>Model:</strong> gpt-test</div>');
    expect(html).toContain('<div><strong>Style:</strong> concise</div>');
  });

  it('renders the PDF on the server and saves the result, dropping greetings', async () => {
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    exportPdfOnServer.mockResolvedValue(pdf);

    const result = await exportChatToFormat(messages, settings, 'pdf', {
      appId: 'chat',
      appName: 'Chat',
      template: 'minimal',
      watermark: { text: '', position: 'bottom-left', opacity: 0.3 },
      language: 'de'
    });

    expect(result).toEqual({ success: true, filename: 'chat.pdf' });
    expect(exportPdfOnServer).toHaveBeenCalledTimes(1);
    const payload = exportPdfOnServer.mock.calls[0][0];
    expect(payload).toMatchObject({
      kind: 'chat',
      appId: 'chat',
      appName: 'Chat',
      filename: 'chat.pdf',
      template: 'minimal',
      language: 'de',
      // A cleared watermark text is sent as '', so it means "no watermark", not "platform default".
      watermark: { text: '', position: 'bottom-left', opacity: 0.3 },
      settings
    });
    expect(payload.messages.map(m => m.role)).toEqual(['user', 'assistant']);
    expect(saveBlobAs).toHaveBeenCalledWith(pdf, 'chat.pdf');
  });

  it("sends the addresses of the chat's sources with the PDF, so other links print as text", async () => {
    exportPdfOnServer.mockResolvedValue(new Blob(['%PDF'], { type: 'application/pdf' }));
    await exportChatToFormat(
      [
        {
          role: 'assistant',
          content: 'x',
          sources: {
            items: [
              { url: 'https://notes.example.org/r' },
              { url: 'https://blocked.example/x', read: { ok: false } }
            ]
          }
        }
      ],
      settings,
      'pdf',
      { appName: 'Chat' }
    );
    expect(exportPdfOnServer.mock.calls[0][0].verifiedLinks).toEqual([
      'https://notes.example.org/r'
    ]);
  });

  it('reports a failed save instead of claiming the export succeeded', async () => {
    // ExportDialog closes itself after anything that does not throw, so a download the browser
    // refused to start has to surface as an error — for the client-side formats and for the PDF.
    saveBlobAs.mockReturnValue(false);
    exportPdfOnServer.mockResolvedValue(new Blob(['%PDF'], { type: 'application/pdf' }));

    await expect(exportChatToFormat(messages, settings, 'markdown')).rejects.toMatchObject({
      message: 'The download of chat.md could not be started',
      // ExportDialog translates the message by this code, with the filename filled in.
      code: EXPORT_DOWNLOAD_FAILED,
      filename: 'chat.md'
    });
    await expect(exportChatToFormat(messages, settings, 'json')).rejects.toThrow(
      'The download of chat.json could not be started'
    );
    await expect(exportChatToFormat(messages, settings, 'pdf')).rejects.toThrow(
      'The download of chat.pdf could not be started'
    );
  });

  // Names that exist on every object must not be mistaken for a format.
  it.each(['docx-ish', 'constructor', 'toString', '__proto__', ''])(
    'rejects the unsupported format "%s"',
    async format => {
      await expect(exportChatToFormat(messages, settings, format)).rejects.toThrow(
        `Unsupported export format: ${format}`
      );
      expect(downloads).toHaveLength(0);
    }
  );

  it('always returns a promise, so callers can await or catch it for every format', async () => {
    exportPdfOnServer.mockResolvedValue(new Blob(['%PDF']));
    for (const format of ['pdf', 'json', 'jsonl', 'markdown', 'html', 'nope']) {
      const result = exportChatToFormat(messages, settings, format);
      expect(result).toBeInstanceOf(Promise);
      await Promise.allSettled([result]);
    }
  });
});

describe('getExportErrorMessage', () => {
  const translate = jest.fn((key, fallback, options) => `${key}|${fallback}|${options.filename}`);
  beforeEach(() => translate.mockClear());

  it('translates a download that could not be started, with the filename', () => {
    const error = Object.assign(new Error('English fallback'), {
      code: EXPORT_DOWNLOAD_FAILED,
      filename: 'chat.json'
    });

    expect(getExportErrorMessage(error, translate)).toBe(
      'pages.appChat.export.downloadFailed|The download of {{filename}} could not be started|chat.json'
    );
  });

  it('uses a key that exists in English, with the same text as its default', () => {
    // The default the code passes to translate() and the shipped English string must not drift apart.
    const error = Object.assign(new Error('x'), { code: EXPORT_DOWNLOAD_FAILED, filename: 'f' });
    getExportErrorMessage(error, translate);
    const [key, fallback] = translate.mock.calls[0];
    const english = key
      .split('.')
      .reduce((node, part) => node?.[part], require('../../../shared/i18n/en.json'));

    expect(english).toBe(fallback);
  });

  it('shows any other error as its own message, without translating it', () => {
    expect(getExportErrorMessage(new Error('boom'), translate)).toBe('boom');
    expect(translate).not.toHaveBeenCalled();
  });

  it('returns nothing for an error without a message, so the dialog can fall back', () => {
    expect(getExportErrorMessage({}, translate)).toBeUndefined();
  });

  it('turns the error a failed download really throws into the translated text', async () => {
    saveBlobAs.mockReturnValue(false);
    const error = await exportChatToFormat([{ role: 'user', content: 'hi' }], {}, 'markdown').catch(
      thrown => thrown
    );

    expect(getExportErrorMessage(error, translate)).toContain('|chat.md');
  });
});

describe('download failure message', () => {
  // ExportDialog shows this when a download cannot be started; it fills in the filename.
  const message = lang =>
    require(`../../../shared/i18n/${lang}.json`).pages.appChat.export.downloadFailed;

  it.each(['en', 'de'])('is shipped in %s with the filename placeholder', lang => {
    expect(message(lang)).toContain('{{filename}}');
  });

  it('is actually translated, not an English copy', () => {
    expect(message('de')).not.toBe(message('en'));
  });
});
