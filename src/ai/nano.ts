import { AiUnavailable, type AiBackend, type AiStatus, type JsonRequest } from './types';

/**
 * Chrome's built-in Prompt API (Gemini Nano). Stable for web pages since Chrome 148, desktop only
 * in practice (needs ~22 GB free disk and 4 GB VRAM or 16 GB RAM), English/Japanese/Spanish.
 * Not available in workers, so it runs on the main thread; the model itself runs out of process.
 */

type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

interface LMSession {
  prompt(input: string, opts?: { responseConstraint?: object; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}

interface LMOptions {
  initialPrompts?: { role: 'system' | 'user' | 'assistant'; content: string }[];
  expectedInputs?: { type: 'text'; languages?: string[] }[];
  expectedOutputs?: { type: 'text'; languages?: string[] }[];
  temperature?: number;
  topK?: number;
  signal?: AbortSignal;
  monitor?: (m: EventTarget) => void;
}

interface LanguageModelApi {
  availability(opts?: LMOptions): Promise<Availability>;
  create(opts?: LMOptions): Promise<LMSession>;
  params?(): Promise<{ defaultTopK: number }>;
}

const IO: Pick<LMOptions, 'expectedInputs' | 'expectedOutputs'> = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

function api(): LanguageModelApi | undefined {
  return (globalThis as unknown as { LanguageModel?: LanguageModelApi }).LanguageModel;
}

export class NanoBackend implements AiBackend {
  readonly id = 'nano' as const;
  readonly label = 'Gemini Nano (Chrome)';
  // Gemini Nano's context is ~6k tokens; leave room for instructions and the reply.
  readonly inputTokens = 3000;
  private loading?: { progress: number };

  async status(): Promise<AiStatus> {
    const lm = api();
    if (!lm) return { backend: this.id, state: 'unsupported', detail: 'Needs desktop Chrome 148 or later.' };
    if (this.loading) return { backend: this.id, state: 'loading', detail: 'Downloading Gemini Nano…', progress: this.loading.progress };
    let a: Availability;
    try { a = await lm.availability(IO); } catch { a = 'unavailable'; }
    switch (a) {
      case 'available': return { backend: this.id, state: 'ready', detail: 'Built into Chrome. Runs on this device.' };
      case 'downloading': return { backend: this.id, state: 'loading', detail: 'Chrome is downloading Gemini Nano…' };
      case 'downloadable': return { backend: this.id, state: 'download', detail: 'Chrome downloads the model once (a few GB, shared with other sites).' };
      default: return { backend: this.id, state: 'unsupported', detail: 'This device does not meet Chrome’s requirements for Gemini Nano.' };
    }
  }

  async prepare(onProgress?: (progress: number, text: string) => void) {
    const lm = api();
    if (!lm) throw new AiUnavailable('Gemini Nano is not available in this browser');
    this.loading = { progress: 0 };
    try {
      const s = await lm.create({
        ...IO,
        monitor: (m) => m.addEventListener('downloadprogress', (e) => {
          const p = (e as ProgressEvent).loaded;   // already a 0..1 fraction in this API
          this.loading = { progress: p };
          onProgress?.(p, `Downloading Gemini Nano… ${Math.round(p * 100)}%`);
        }),
      });
      s.destroy();
    } finally {
      this.loading = undefined;
    }
  }

  async json<T>(req: JsonRequest): Promise<T> {
    const lm = api();
    if (!lm) throw new AiUnavailable('Gemini Nano is not available in this browser');
    // A fresh session per request keeps earlier chapters out of the context.
    const s = await lm.create({
      ...IO,
      initialPrompts: [{ role: 'system', content: req.system }],
      temperature: req.temperature ?? 0.6,
      topK: 3,
      signal: req.signal,
    });
    try {
      const out = await s.prompt(req.prompt, { responseConstraint: req.schema, signal: req.signal });
      return JSON.parse(out) as T;
    } finally {
      s.destroy();
    }
  }

  async unload() { /* Chrome manages the model's lifetime. */ }
}
