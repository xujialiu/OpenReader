import { describe, expect, it, vi } from 'vitest';
import { lookup, parseFreeDictionary, parseTranslation, parseYoudaoDictionary, type LookupRequest } from '../../src/translation/services';
import { DEFAULT_LOOKUP, parseLookupSettings } from '../../src/translation/settings';

const request: LookupRequest = { ...DEFAULT_LOOKUP, target: 'zh-CN', text: 'hello', mode: 'translation' };
describe('lookup adapters', () => {
  it('keeps usage labels and decodes entities in a malformed Chinese/English page without executing it', () => {
    const page = `<div id="phrsListTab"><span class="phonetic">[test]</span><a data-rel="hello&type=1"></a>
      <div class="trans-container"><ul><li>v. <非正式> first &amp; second<li>n. greeting</ul></div></div>
      <div id="bilingual"><ul><li><p>hello there</p><p>你好</p><p>Example source</p></li></ul></div>`;
    const result = parseYoudaoDictionary(page, 'hello', 'en-zh');
    expect(result.text).toContain('<非正式> first & second');
    expect(result.text).toContain('n. greeting');
    expect(result.text).toContain('Example source');
    expect(result.pronunciations).toEqual([{ label: 'UK', url: 'https://dict.youdao.com/dictvoice?audio=hello&type=1' }]);
    const chinese = parseYoudaoDictionary('<div id="phrsListTab"><div class="trans-container"><ul><p class="wordGroup"><span><a class="search-js">hello</a></span></p></ul></div></div>', '你好', 'zh-en');
    expect(chinese.text).toBe('hello');
    expect(chinese.pronunciations).toEqual([]);
  });
  it('refuses changed/error HTML rather than showing unrelated website text', () => {
    expect(() => parseYoudaoDictionary('<h1>Sign in</h1>', 'hello', 'en-zh')).toThrow('no dictionary entry');
  });
  it('keeps all senses, optional examples and real HTTPS pronunciation only', () => {
    const result = parseFreeDictionary([{ phonetics: [{ audio: '' }, { text: '/x/', audio: '//host/word-us.mp3' }, { audio: 'javascript:bad()' }], meanings: [{ partOfSpeech: 'noun', definitions: [{ definition: 'one', example: 'example' }, { definition: 'two' }] }] }]);
    expect(result.text).toContain('noun\none\n“example”\ntwo');
    expect(result.pronunciations).toEqual([{ label: 'US', url: 'https://host/word-us.mp3' }]);
    expect(() => parseFreeDictionary({ title: 'No Definitions Found' })).toThrow();
  });
  it('joins translated sentences and rejects success-shaped empty replies', () => {
    expect(parseTranslation([[['一', 'one'], ['二', 'two']]], 'google').text).toBe('一二');
    expect(parseTranslation({ errorCode: '0', translation: ['one', 'two'] }, 'youdao').text).toBe('one\ntwo');
    expect(() => parseTranslation({ errorCode: '50' }, 'youdao')).toThrow();
    expect(() => parseTranslation([], 'microsoft')).toThrow();
  });
  it.each([
    ['youdao', { errorCode: '0', translation: ['First.', null] }],
    ['google', [[['First.', '一'], [null, '二'], ['Third.', '三']]]],
    ['google', [[['First.', '一'], ['', '二']]]],
    ['microsoft', [{ translations: [{ text: 'First.' }, {}] }]],
  ] as const)('rejects a partial %s translation without resending the selection (#611)', async (service, data) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(data));
    await expect(lookup({ ...request, service, microsoftKey: 'test-only' }, { fetch: fetcher }))
      .rejects.toThrow('returned no translation');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('keeps translated separators and skips Google pronunciation metadata (#611)', () => {
    const rows = [['First.', '一'], ['\n', '\n'], ['Next.', '二'], [null, null, 'phonetic']];
    expect(parseTranslation([rows], 'google').text).toBe('First.\nNext.');
  });
  it('sends only selected text and automatic source with fixed target to Youdao', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ errorCode: '0', translation: ['你好'] })));
    await lookup({ ...request, microsoftKey: 'must-not-leak' }, { fetch: fetcher });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://aidemo.youdao.com/trans');
    expect(init?.body).toBe('from=auto&to=zh-CHS&q=hello');
    expect(JSON.stringify(init)).not.toContain('must-not-leak');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('still sends English text to the selected translator when the target is English', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ errorCode: '0', translation: ['hello'] })));
    await lookup({ ...request, target: 'en' }, { fetch: fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('https://aidemo.youdao.com/trans');
    expect(fetcher.mock.calls[0][1]?.body).toBe('from=auto&to=en&q=hello');
  });
  it('keeps Microsoft credentials on its own request, never in the URL', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([{ translations: [{ text: '你好' }] }])));
    await lookup({ ...request, service: 'microsoft', microsoftKey: 'test-only', microsoftRegion: 'eastasia' }, { fetch: fetcher });
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toContain('api.cognitive.microsofttranslator.com/translate');
    expect(String(url)).not.toContain('test-only');
    expect(init?.headers).toMatchObject({ 'Ocp-Apim-Subscription-Key': 'test-only', 'Ocp-Apim-Subscription-Region': 'eastasia' });
    expect(JSON.parse(String(init?.body))).toEqual([{ Text: 'hello' }]);
  });
  it('does not retry or fall back after rate limiting', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(lookup({ ...request, service: 'google' }, { fetch: fetcher })).rejects.toThrow('Too many requests');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['dictionary', 404, 'No dictionary entry found.'],
    ['translation', 404, 'The service refused the request (404).'],
    ['translation', 429, 'Too many requests. Wait a moment and retry.'],
    ['dictionary', 503, 'The service refused the request (503).'],
  ] as const)('stops receiving the unused %s HTTP %i body without losing the refusal (#570)', async (mode, status, message) => {
    const response = new Response(new ReadableStream(), { status });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
    await expect(lookup({ ...request, mode }, { fetch: fetcher })).rejects.toThrow(message);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(response.bodyUsed).toBe(false);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it('reads a successful reply without cancelling it', async () => {
    const response = Response.json({ errorCode: '0', translation: ['ok'] });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
    await expect(lookup(request, { fetch: fetcher })).resolves.toMatchObject({ text: 'ok' });
    expect(response.bodyUsed).toBe(true);
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  });
  it.each([
    { ...request, mode: 'dictionary', direction: 'en-en' },
    { ...request, mode: 'dictionary', direction: 'en-zh' },
    request,
  ] satisfies LookupRequest[])('reports a lost connection on send or body read for $mode $direction (#264)', async (query) => {
    const message = 'Could not reach the service. Check your connection and retry.';
    const offline = async () => { throw new Error('fetch failed: The Internet connection appears to be offline.'); };
    const interrupted = async () => new Response(new ReadableStream({
      start(controller) { controller.error(new Error('The network connection was lost.')); },
    }));
    await expect.soft(lookup(query, { fetch: offline })).rejects.toThrow(message);
    await expect.soft(lookup(query, { fetch: interrupted })).rejects.toThrow(message);
  });
  it('distinguishes a complete unreadable reply from a lost connection', async () => {
    await expect(lookup(request, { fetch: async () => new Response('{') }))
      .rejects.toThrow('The service returned an unreadable reply.');
  });
  it('keeps the timeout message when Expo rejects an aborted request', async () => {
    vi.useFakeTimers();
    try {
      const fetcher: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('fetch failed: The operation was aborted.')));
      });
      const check = expect(lookup(request, { fetch: fetcher })).rejects.toThrow('The service took too long. Try again.');
      await vi.advanceTimersByTimeAsync(15000);
      await check;
    } finally {
      vi.useRealTimers();
    }
  });
  it('cancels in-flight requests when the selection is replaced', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const pending = lookup(request, { fetch: fetcher, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow('aborted');
  });
  it.each([
    ['甲', '吉'],
    ['甲', '𠮷'],
    ['𠮷', '𠮷'],
  ])('sends 4,999 copies of %s followed by %s in full', async (repeated, last) => {
    const text = repeated.repeat(4999) + last;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ errorCode: 0, translation: ['ok'] }));
    await expect(lookup({ ...request, text }, { fetch: fetcher })).resolves.toMatchObject({ text: 'ok' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [, init] = fetcher.mock.calls[0];
    expect(new URLSearchParams(String(init?.body)).get('q')).toBe(text);
  });
  it.each(['吉', '𠮷'])('rejects 5,001 characters ending in %s before making a request', async (last) => {
    const text = '甲'.repeat(5000) + last;
    const fetcher = vi.fn<typeof fetch>();
    await expect(lookup({ ...request, text }, { fetch: fetcher })).rejects.toThrow('Select at most 5,000 characters.');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('projects persisted settings without keys and repairs unknown enum values', () => {
    expect(parseLookupSettings({ enabled: true, pauseReading: false, direction: 'xx', target: 'en', service: 'google', microsoftKey: 'secret' }))
      .toEqual({ ...DEFAULT_LOOKUP, enabled: true, pauseReading: false, target: 'en', service: 'google' });
  });
});
