import { AiUnavailable, type AiBackend, type AiStatus, type JsonRequest } from './types';
import type { WorkerMessage, WorkerRequest } from './webllm.worker';

/** Models offered in settings: small enough for a phone, ordered from lightest to best. */
export const WEBLLM_MODELS = [
  { id: 'Qwen3-1.7B', label: 'Qwen3 1.7B', size: '2.0 GB', note: 'Recommended for phones' },
  { id: 'Qwen3.5-2B', label: 'Qwen3.5 2B', size: '2.2 GB', note: 'Newer, needs a bit more memory' },
  { id: 'Llama-3.2-3B-Instruct', label: 'Llama 3.2 3B', size: '2.3 GB', note: '' },
  { id: 'Qwen3-4B', label: 'Qwen3 4B', size: '3.4 GB', note: 'Best questions; tablets and desktops' },
] as const;

export type WebLlmModel = (typeof WEBLLM_MODELS)[number]['id'];

type Op = WorkerRequest extends infer R ? R extends { op: infer O } ? O : never : never;
type Args<O extends Op> = Omit<Extract<WorkerRequest, { op: O }>, 'id' | 'op'>;

/**
 * WebLLM: open models compiled for WebGPU, run in a worker. Weights download from Hugging Face
 * once and are kept in the browser's cache storage.
 */
export class WebLlmBackend implements AiBackend {
  readonly id = 'webllm' as const;
  readonly label = 'WebLLM (in browser)';
  // All offered models have a 4k context; leave room for instructions and the reply.
  readonly inputTokens = 2200;
  private worker?: Worker;
  private pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private nextId = 1;
  private loadedId?: string;
  private loadingId?: string;
  private loadPromise?: Promise<void>;
  private progress?: { progress: number; text: string };
  private onProgress?: (progress: number, text: string) => void;
  private f16?: Promise<boolean>;

  constructor(private model: () => WebLlmModel) {}

  private call<O extends Op>(op: O, args: Args<O>): Promise<unknown> {
    if (!this.worker) {
      this.worker = new Worker(new URL('./webllm.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
        const m = e.data;
        if ('progress' in m) {
          this.progress = { progress: m.progress, text: m.text };
          this.onProgress?.(m.progress, m.text);
          return;
        }
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.ok) p?.resolve(m.result); else p?.reject(new Error(m.error));
      };
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker!.postMessage({ id, op, ...args });
    });
  }

  /** Full prebuilt id: 16-bit shaders where the GPU supports them, else the 32-bit build. */
  private async modelId() {
    this.f16 ??= (async () => {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
      const adapter = await gpu?.requestAdapter().catch(() => null);
      return !!adapter?.features.has('shader-f16');
    })();
    return `${this.model()}-${(await this.f16) ? 'q4f16_1' : 'q4f32_1'}-MLC`;
  }

  async status(): Promise<AiStatus> {
    const info = WEBLLM_MODELS.find((m) => m.id === this.model()) ?? WEBLLM_MODELS[0];
    if (!('gpu' in navigator)) {
      return { backend: this.id, state: 'unsupported', detail: window.isSecureContext ? 'This browser has no WebGPU.' : 'WebGPU needs HTTPS (or localhost).' };
    }
    const id = await this.modelId();
    if (this.loadingId === id) {
      return { backend: this.id, state: 'loading', detail: this.progress?.text || 'Starting…', progress: this.progress?.progress ?? 0 };
    }
    if (this.loadedId === id) return { backend: this.id, state: 'ready', detail: `${info.label} loaded.` };
    const cached = await this.call('cached', { model: id }).catch(() => false);
    return cached
      ? { backend: this.id, state: 'ready', detail: `${info.label} downloaded. Loads when needed.` }
      : { backend: this.id, state: 'download', detail: `${info.label}: one-time download of about ${info.size}.` };
  }

  async prepare(onProgress?: (progress: number, text: string) => void) {
    this.onProgress = onProgress;
    await this.load();
  }

  private async load() {
    if (!('gpu' in navigator)) throw new AiUnavailable('WebGPU is not available');
    const id = await this.modelId();
    if (this.loadedId === id) return;
    if (this.loadingId === id && this.loadPromise) return this.loadPromise;
    this.loadingId = id;
    this.progress = { progress: 0, text: 'Starting…' };
    this.loadPromise = (async () => {
      try {
        await this.call('load', { model: id });
        this.loadedId = id;
      } finally {
        if (this.loadingId === id) this.loadingId = undefined;
        this.progress = undefined;
      }
    })();
    return this.loadPromise;
  }

  async json<T>(req: JsonRequest): Promise<T> {
    await this.load();
    const abort = () => { this.call('interrupt', {}); };
    req.signal?.addEventListener('abort', abort);
    try {
      const text = await this.call('chat', {
        req: { system: req.system, prompt: req.prompt, schema: JSON.stringify(req.schema), temperature: req.temperature ?? 0.6 },
      }) as string;
      req.signal?.throwIfAborted();
      return JSON.parse(text) as T;
    } finally {
      req.signal?.removeEventListener('abort', abort);
    }
  }

  async unload(forget = false) {
    const id = await this.modelId();
    this.loadedId = undefined;
    if (this.worker) await this.call('unload', {}).catch(() => {});
    if (forget) await this.call('delete', { model: id }).catch(() => {});
  }
}
