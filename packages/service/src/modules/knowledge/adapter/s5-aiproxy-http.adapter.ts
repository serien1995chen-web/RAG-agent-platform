import axios, { type AxiosError, type AxiosRequestConfig } from 'axios';
import type {
  S5ModelAdapterResponse,
  S5ModelInvocation,
  S5ModelInvocationAdapterPort,
  S5ModelType,
} from '../application/s5-model-gateway.port';
import { S5ModelTransportError } from '../application/s5-model-gateway.port';
import { embeddingInputItems } from '../application/s5-model-gateway';
import { parseModelResponse } from './s5-model-response.schema';

export interface S5HttpResponse<T = unknown> {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  data: T;
}

export interface S5HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  responseType?: 'json' | 'arraybuffer';
}

export interface S5HttpTransportPort {
  request<T = unknown>(input: S5HttpRequest): Promise<S5HttpResponse<T>>;
}

export class AxiosS5HttpTransport implements S5HttpTransportPort {
  async request<T = unknown>(input: S5HttpRequest): Promise<S5HttpResponse<T>> {
    const config: AxiosRequestConfig = {
      method: input.method,
      url: input.url,
      headers: input.headers,
      data: input.body,
      timeout: input.timeoutMs,
      responseType: input.responseType ?? 'json',
      validateStatus: () => true,
      transitional: { clarifyTimeoutError: true },
    };
    try {
      const response = await axios.request<T>(config);
      return {
        status: response.status,
        headers: response.headers as Record<string, string | string[] | undefined>,
        data: response.data,
      };
    } catch (error) {
      const axiosError = error as AxiosError;
      if (
        axiosError.code === 'ECONNABORTED' ||
        axiosError.code === 'ETIMEDOUT' ||
        axiosError.name === 'TimeoutError'
      ) {
        throw new S5ModelTransportError('timeout', null, null, 'aiproxy_timeout');
      }
      throw new S5ModelTransportError('provider', null, null, 'aiproxy_unavailable');
    }
  }
}

export function joinAiproxyUrl(baseUrl: string, path: string): string {
  const url = new URL(baseUrl);
  const basePath = url.pathname.replace(/\/+$/, '');
  const suffix = path.startsWith('/') ? path : `/${path}`;
  url.pathname = basePath.endsWith('/v1')
    ? `${basePath}${suffix.replace(/^\/v1/, '')}`
    : `${basePath}/v1${suffix.replace(/^\/v1/, '')}`;
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function normalizeAiproxyToken(token: string): string {
  let value = token.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value.replace(/^Bearer\s+/i, '').trim();
}

const ENDPOINT_BY_KIND: Record<S5ModelType, string> = {
  llm: '/v1/chat/completions',
  vlm: '/v1/chat/completions',
  embedding: '/v1/embeddings',
  rerank: '/v1/rerank',
  stt: '/v1/audio/transcriptions',
  tts: '/v1/audio/speech',
};

const TIMEOUT_BY_KIND: Record<S5ModelType, number> = {
  llm: 120_000,
  vlm: 120_000,
  embedding: 60_000,
  rerank: 30_000,
  stt: 120_000,
  tts: 60_000,
};

function formDataOf(input: Extract<S5ModelInvocation, { kind: 'stt' }>): FormData {
  if (!input.audio) {
    throw new S5ModelTransportError('validation', null, null, 'stt_file_payload_required');
  }
  const form = new FormData();
  form.append('model', input.modelId);
  form.append(
    'file',
    new Blob([new Uint8Array(input.audio).buffer], { type: input.mimeType }),
    `audio.${input.mimeType.split('/')[1] ?? 'bin'}`,
  );
  return form;
}

function sttAudioData(input: Extract<S5ModelInvocation, { kind: 'stt' }>): string {
  if (input.audioUrl) return input.audioUrl;
  if (!input.audio) {
    throw new S5ModelTransportError('validation', null, null, 'stt_audio_payload_required');
  }
  return `data:${input.mimeType ?? 'audio/mpeg'};base64,${Buffer.from(input.audio).toString('base64')}`;
}

function audioFormat(mimeType: string): string {
  return (
    {
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/webm': 'webm',
      'audio/ogg': 'ogg',
      'audio/flac': 'flac',
      'audio/mp4': 'mp4',
      'audio/m4a': 'm4a',
    }[mimeType.toLowerCase()] ??
    mimeType.split('/')[1] ??
    'bin'
  );
}

function vlmMessages(input: Extract<S5ModelInvocation, { kind: 'vlm' }>): unknown[] {
  const imageParts = (input.imageUrls ?? []).map((url) => ({
    type: 'image_url',
    image_url: { url },
  }));
  const messages = input.messages.map((message) => {
    if (typeof message !== 'object' || message === null) return message;
    return { ...(message as Record<string, unknown>) };
  });
  const last = messages.at(-1);
  if (
    typeof last === 'object' &&
    last !== null &&
    (last as Record<string, unknown>).role === 'user'
  ) {
    const user = last as Record<string, unknown>;
    const content = Array.isArray(user.content)
      ? [...user.content, ...imageParts]
      : [{ type: 'text', text: String(user.content ?? '') }, ...imageParts];
    messages[messages.length - 1] = { ...user, content };
    return messages;
  }
  return [...messages, { role: 'user', content: imageParts }];
}

function bodyOf(
  input: S5ModelInvocation,
  routing: {
    providerOnly?: readonly string[];
    rerankProtocol: 'openai' | 'alibaba-native';
    ttsProtocol: 'openai' | 'minimax-native';
    sttProtocol: 'openai' | 'chat-audio-native' | 'dashscope-multimodal-native';
    defaultTtsVoice?: string;
  },
): unknown {
  const provider =
    routing.providerOnly && routing.providerOnly.length > 0
      ? { only: [...routing.providerOnly] }
      : undefined;
  switch (input.kind) {
    case 'llm':
      return {
        model: input.modelId,
        messages: input.messages,
        max_tokens: input.maxOutputTokens,
      };
    case 'vlm':
      return {
        model: input.modelId,
        messages: vlmMessages(input),
        ...(input.maxOutputTokens === undefined ? {} : { max_tokens: input.maxOutputTokens }),
      };
    case 'embedding': {
      const items = embeddingInputItems(input);
      const textInputs = items.map((item) => (item.type === 'text' ? item.text : null));
      const standardInput =
        textInputs.every((item) => item !== null) && textInputs.length > 0
          ? textInputs.length === 1
            ? textInputs[0]
            : textInputs
          : items;
      return {
        model: input.modelId,
        input: standardInput,
        ...(provider ? { provider } : {}),
      };
    }
    case 'rerank':
      if (routing.rerankProtocol === 'alibaba-native') {
        return {
          model: input.modelId,
          input: {
            query: input.query,
            documents: input.candidates,
          },
          parameters: { top_n: input.candidates.length },
          ...(provider ? { provider } : {}),
        };
      }
      return {
        model: input.modelId,
        query: input.query,
        documents: input.candidates,
        ...(provider ? { provider } : {}),
      };
    case 'stt':
      if (routing.sttProtocol === 'dashscope-multimodal-native') {
        return {
          model: input.modelId,
          input: {
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'input_audio',
                    input_audio: {
                      data: sttAudioData(input),
                    },
                  },
                ],
              },
            ],
          },
          parameters: { format: audioFormat(input.mimeType ?? 'audio/mpeg') },
        };
      }
      if (routing.sttProtocol === 'chat-audio-native') {
        return {
          model: input.modelId,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'input_audio',
                  input_audio: {
                    data: sttAudioData(input),
                  },
                },
              ],
            },
          ],
        };
      }
      return formDataOf(input);
    case 'tts':
      if (routing.ttsProtocol === 'minimax-native') {
        return {
          model: input.modelId,
          text: input.text,
          output_format: 'url',
          voice_setting: {
            voice_id: input.voice ?? routing.defaultTtsVoice,
            speed: 1,
            vol: 1,
            pitch: 0,
          },
          audio_setting: {
            sample_rate: 32_000,
            bitrate: 128_000,
            format: 'mp3',
            channel: 1,
          },
        };
      }
      return { model: input.modelId, input: input.text, voice: input.voice };
  }
}

function nativeTtsPayload(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return payload;
  const record = payload as {
    data?: { audio?: unknown };
    extra_info?: { usage_characters?: unknown };
  };
  const encoded = record.data?.audio;
  if (typeof encoded !== 'string' || encoded.length === 0) return payload;
  const audioUrl = /^https?:\/\//i.test(encoded) ? encoded : undefined;
  const audio = audioUrl
    ? undefined
    : Uint8Array.from(Buffer.from(encoded.replace(/^data:audio\/[^;]+;base64,/, ''), 'hex'));
  const usageCharacters = Number(record.extra_info?.usage_characters);
  return {
    ...(audioUrl ? { audioUrl } : {}),
    ...(audio ? { audio } : {}),
    mimeType: 'audio/mpeg',
    ...(Number.isInteger(usageCharacters) && usageCharacters >= 0 ? { usageCharacters } : {}),
  };
}

function nativeSttPayload(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return payload;
  const record = payload as {
    choices?: Array<{ message?: { content?: unknown } }>;
    usage?: unknown;
  };
  const content = record.choices?.[0]?.message?.content;
  return typeof content === 'string' ? { text: content, usage: record.usage } : payload;
}

function dashscopeSttPayload(payload: unknown): unknown {
  if (typeof payload !== 'object' || payload === null) return payload;
  const record = payload as {
    output?: { text?: unknown };
    usage?: {
      duration?: unknown;
      input_tokens?: unknown;
      output_tokens?: unknown;
    };
  };
  if (typeof record.output?.text !== 'string') return payload;
  const inputTokens = Number(record.usage?.input_tokens);
  const outputTokens = Number(record.usage?.output_tokens);
  const duration = Number(record.usage?.duration);
  return {
    text: record.output.text,
    ...(Number.isFinite(duration) && duration >= 0 ? { duration_seconds: duration } : {}),
    usage: {
      ...(Number.isInteger(inputTokens) && inputTokens >= 0 ? { prompt_tokens: inputTokens } : {}),
      ...(Number.isInteger(outputTokens) && outputTokens >= 0
        ? { completion_tokens: outputTokens }
        : {}),
    },
  };
}

function retryAfterMs(response: S5HttpResponse): number | null {
  const raw = response.headers['retry-after'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 5_000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.min(Math.max(date - Date.now(), 0), 5_000) : null;
}

function responseDurationSeconds(response: S5HttpResponse): number | undefined {
  const raw =
    response.headers['x-audio-duration-seconds'] ??
    response.headers['x-duration-seconds'] ??
    response.headers['content-duration'];
  const value = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export class S5AiproxyHttpAdapter implements S5ModelInvocationAdapterPort {
  constructor(
    private readonly input: {
      baseUrl: string;
      token: string;
      transport: S5HttpTransportPort;
      providerOnly?: readonly string[];
      rerankProtocol?: 'openai' | 'alibaba-native';
      ttsProtocol?: 'openai' | 'minimax-native';
      sttProtocol?: 'openai' | 'chat-audio-native' | 'dashscope-multimodal-native';
      defaultTtsVoice?: string;
    },
  ) {}

  async invoke<T = unknown>(
    invocation: S5ModelInvocation,
    context: {
      workspaceId: string;
      requestId: string;
      traceId: string;
    } = { workspaceId: 'runtime', requestId: 'runtime', traceId: 'runtime' },
  ): Promise<S5ModelAdapterResponse<T>> {
    const rerankProtocol = this.input.rerankProtocol ?? 'openai';
    const ttsProtocol = this.input.ttsProtocol ?? 'openai';
    const sttProtocol = this.input.sttProtocol ?? 'openai';
    const endpoint =
      invocation.kind === 'rerank' && rerankProtocol === 'alibaba-native'
        ? new URL('/gateway/alibaba/text-rerank/v1', this.input.baseUrl).toString()
        : invocation.kind === 'tts' && ttsProtocol === 'minimax-native'
          ? new URL('/gateway/minimax/v1/t2a_v2', this.input.baseUrl).toString()
          : invocation.kind === 'stt' && sttProtocol === 'chat-audio-native'
            ? new URL('/gateway/v1/chat/completions', this.input.baseUrl).toString()
            : invocation.kind === 'stt' && sttProtocol === 'dashscope-multimodal-native'
              ? new URL(
                  '/gateway/alibaba/api/v1/services/aigc/multimodal-generation/generation',
                  this.input.baseUrl,
                ).toString()
              : joinAiproxyUrl(this.input.baseUrl, ENDPOINT_BY_KIND[invocation.kind]);
    const response = await this.input.transport.request<T>({
      method: 'POST',
      url: endpoint,
      headers: {
        Authorization: `Bearer ${normalizeAiproxyToken(this.input.token)}`,
        'Content-Type':
          invocation.kind === 'stt' && sttProtocol === 'openai'
            ? 'multipart/form-data'
            : 'application/json',
        Accept:
          invocation.kind === 'tts' && ttsProtocol === 'openai' ? 'audio/mpeg' : 'application/json',
        'X-Workspace-Id': context.workspaceId,
        'X-Request-Id': context.requestId,
        'X-Trace-Id': context.traceId,
      },
      body: bodyOf(invocation, {
        ...(this.input.providerOnly ? { providerOnly: this.input.providerOnly } : {}),
        rerankProtocol,
        ttsProtocol,
        sttProtocol,
        ...(this.input.defaultTtsVoice ? { defaultTtsVoice: this.input.defaultTtsVoice } : {}),
      }),
      timeoutMs: TIMEOUT_BY_KIND[invocation.kind],
      responseType: invocation.kind === 'tts' && ttsProtocol === 'openai' ? 'arraybuffer' : 'json',
    });
    if (response.status === 401 || response.status === 403) {
      throw new S5ModelTransportError('auth', response.status, null, 'aiproxy_auth_rejected');
    }
    if (response.status === 429) {
      throw new S5ModelTransportError(
        'rate_limit',
        response.status,
        retryAfterMs(response),
        'aiproxy_rate_limited',
      );
    }
    if (response.status >= 500) {
      throw new S5ModelTransportError(
        'provider',
        response.status,
        retryAfterMs(response),
        'aiproxy_unavailable',
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new S5ModelTransportError('contract', response.status, null, 'aiproxy_http_error');
    }
    try {
      const responseData =
        invocation.kind === 'rerank' && rerankProtocol === 'alibaba-native'
          ? {
              results: (
                response.data as {
                  output?: { results?: unknown[] };
                }
              ).output?.results,
              usage: (response.data as { usage?: unknown }).usage,
            }
          : invocation.kind === 'tts' && ttsProtocol === 'minimax-native'
            ? nativeTtsPayload(response.data)
            : invocation.kind === 'stt' && sttProtocol === 'chat-audio-native'
              ? nativeSttPayload(response.data)
              : invocation.kind === 'stt' && sttProtocol === 'dashscope-multimodal-native'
                ? dashscopeSttPayload(response.data)
                : response.data;
      const parsed = parseModelResponse({
        kind: invocation.kind,
        data: responseData,
        ...(invocation.kind === 'embedding' ? { dimension: invocation.dimension } : {}),
        ...(invocation.kind === 'tts'
          ? {
              inputText: invocation.text,
              durationSeconds: responseDurationSeconds(response),
            }
          : {}),
      });
      return {
        data: parsed.data as T,
        status: response.status,
        quantity: parsed.quantity,
        ...(parsed.quantityUnit ? { quantityUnit: parsed.quantityUnit } : {}),
        usage: parsed.usage,
      };
    } catch (error) {
      const kind =
        error instanceof Error && error.message === 'embedding_dimension_mismatch'
          ? 'contract'
          : 'contract';
      throw new S5ModelTransportError(
        kind,
        response.status,
        null,
        error instanceof Error ? error.message : 'model_response_invalid',
      );
    }
  }
}

export class S5MockAiproxyTransport implements S5HttpTransportPort {
  async request<T = unknown>(input: S5HttpRequest): Promise<S5HttpResponse<T>> {
    const path = new URL(input.url).pathname;
    if (path.endsWith('/embeddings')) {
      const body = input.body as {
        model: string;
        input: string | Array<string | Record<string, unknown>>;
      };
      const dimension = Number(/-(\d+)$/.exec(body.model)?.[1] ?? 0);
      const items = Array.isArray(body.input) ? body.input : [body.input];
      return {
        status: 200,
        headers: {},
        data: {
          data: items.map((item, index) => ({
            index,
            embedding: Array.from({ length: dimension }, (_, vectorIndex) => {
              const stable = JSON.stringify(item) || 'item';
              const byte = Buffer.from(stable, 'utf8')[(index + vectorIndex) % stable.length] ?? 0;
              return vectorIndex === 0 ? 1 : ((byte - 127.5) / 127.5) * 0.01;
            }),
          })),
          usage: { prompt_tokens: 0, total_tokens: 0 },
        } as T,
      };
    }
    if (path.endsWith('/chat/completions')) {
      const body = input.body as { messages?: unknown[] };
      const content = JSON.stringify(body.messages ?? []);
      const imageInput = content.includes('"image_url"');
      const plannerInput = content.includes('Return only a JSON object with queries');
      return {
        status: 200,
        headers: {},
        data: {
          choices: [
            {
              message: {
                content: imageInput
                  ? JSON.stringify({
                      caption: `mock caption ${Buffer.from(content).toString('base64url').slice(0, 12)}`,
                    })
                  : plannerInput
                    ? JSON.stringify({ queries: ['mock deep query'], sufficient: true })
                    : 'mock response',
              },
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: 0 },
        } as T,
      };
    }
    if (path.endsWith('/audio/speech')) {
      return {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
        data: new Uint8Array() as T,
      };
    }
    return {
      status: 200,
      headers: {},
      data: {
        text: path.endsWith('/audio/transcriptions') ? 'mock transcript' : 'mock',
        results: [],
      } as T,
    };
  }
}
