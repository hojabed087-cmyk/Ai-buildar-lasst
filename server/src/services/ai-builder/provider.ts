export interface AiBuilderProviderConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiBuilderChatMessage {
  role: 'system' | 'user';
  content: string;
}

export interface AiBuilderChatOptions {
  maxTokens: number;
  stream: boolean;
  onDelta?: (delta: string) => void;
  signal: AbortSignal;
}

export interface AiBuilderChatResult {
  content: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function isGptModel(model: string): boolean {
  return /^(gpt-|o\d|chatgpt-)/i.test(model);
}

function extractDelta(payload: unknown): string {
  const choice = (payload as {
    choices?: { delta?: { content?: string | null }; message?: { content?: string | null } }[]
  })?.choices?.[0];
  return choice?.delta?.content ?? choice?.message?.content ?? '';
}

async function readStream(res: Response, onDelta: (delta: string) => void): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line.startsWith('data:')) {
        const data = line.slice(5).trim();
        if (data && data !== '[DONE]') {
          try {
            const delta = extractDelta(JSON.parse(data));
            if (delta) {
              content += delta;
              onDelta(delta);
            }
          } catch {
            // Ignore malformed keep-alive frames; the next frame may be valid.
          }
        }
      }
      newline = buffer.indexOf('\n');
    }
  }
  return content;
}

/**
 * AI Builder's provider boundary. The Studio depends on this small contract,
 * not on the legacy router, provider registry, or shared gateway credentials.
 */
export function createAiBuilderProvider(config: AiBuilderProviderConfig) {
  async function chat(
    messages: AiBuilderChatMessage[],
    options: AiBuilderChatOptions,
    streamFallback = true,
  ): Promise<AiBuilderChatResult> {
    if (!config.apiKey.trim()) {
      throw new Error('Configure an AI Builder provider API key in Studio settings before generating.');
    }

    const base = config.baseUrl.replace(/\/+$/, '');
    const url = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      stream: options.stream,
      ...(isGptModel(config.model)
        ? { max_completion_tokens: options.maxTokens, reasoning: { effort: 'low' } }
        : { max_tokens: options.maxTokens }),
    };

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const timeout = AbortSignal.timeout(240_000);
      const signal = AbortSignal.any([options.signal, timeout]);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        });

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          const detail = text.slice(0, 400);
          lastError = new Error(`LLM endpoint returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
          if (res.status === 400 && options.stream && streamFallback && /stream/i.test(detail)) {
            return chat(messages, { ...options, stream: false }, false);
          }
          if (res.status === 429 || res.status >= 500) {
            await new Promise(resolve => setTimeout(resolve, 1200 * (attempt + 1)));
            continue;
          }
          throw lastError;
        }

        const contentType = res.headers.get('content-type') ?? '';
        if (options.stream && contentType.includes('text/event-stream')) {
          return { content: await readStream(res, options.onDelta ?? (() => {})) };
        }

        const json = await res.json() as {
          choices?: { message?: { content?: string | null } }[];
          error?: string | { message?: string };
          usage?: AiBuilderChatResult['usage'];
        };
        const errorMessage = typeof json.error === 'string' ? json.error : json.error?.message;
        if (errorMessage && options.stream && streamFallback) {
          return chat(messages, { ...options, stream: false }, false);
        }
        if (errorMessage) throw new Error(errorMessage);
        const content = json.choices?.[0]?.message?.content ?? '';
        if (content && options.onDelta) options.onDelta(content);
        return { content, usage: json.usage };
      } catch (error) {
        if (options.signal.aborted) throw error;
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt === 1) break;
        await new Promise(resolve => setTimeout(resolve, 1200));
      }
    }
    throw lastError ?? new Error('LLM request failed');
  }

  return { chat };
}
