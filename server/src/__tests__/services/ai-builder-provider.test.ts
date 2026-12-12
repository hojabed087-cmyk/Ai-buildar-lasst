import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAiBuilderProvider } from '../../services/ai-builder/provider.js';

afterEach(() => vi.unstubAllGlobals());

const config = {
  baseUrl: 'https://provider.example/v1',
  apiKey: 'test-key',
  model: 'test-model',
};

const signal = new AbortController().signal;

describe('AI Builder provider', () => {
  it('rejects generation when no direct provider key is configured', async () => {
    const provider = createAiBuilderProvider({ ...config, apiKey: '' });
    await expect(provider.chat([{ role: 'user', content: 'hello' }], {
      maxTokens: 32,
      stream: false,
      signal,
    })).rejects.toThrow('Configure an AI Builder provider API key');
  });

  it('sends a direct OpenAI-compatible non-streaming request', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: 'generated' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAiBuilderProvider(config);
    const result = await provider.chat([{ role: 'user', content: 'hello' }], {
      maxTokens: 32,
      stream: false,
      signal,
    });

    expect(result.content).toBe('generated');
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://provider.example/v1/chat/completions');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer test-key' });
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'test-model', stream: false });
  });

  it('emits content from an OpenAI-compatible SSE response', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n'));
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":" world"}}]}\n\ndata: [DONE]\n\n'));
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })));

    const deltas: string[] = [];
    const provider = createAiBuilderProvider(config);
    const result = await provider.chat([{ role: 'user', content: 'hello' }], {
      maxTokens: 32,
      stream: true,
      signal,
      onDelta: delta => deltas.push(delta),
    });

    expect(result.content).toBe('hello world');
    expect(deltas).toEqual(['hello', ' world']);
  });
});
