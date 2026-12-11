import { MockBackend } from './mock';
import { NanoBackend } from './nano';
import { WEBLLM_MODELS, WebLlmBackend, type WebLlmModel } from './webllm';
import type { AiBackend, AiStatus, BackendId, JsonRequest } from './types';

export { WEBLLM_MODELS, type WebLlmModel };
export type { AiStatus, BackendId } from './types';

export interface AiConfig {
  /** Write quiz questions while reading. */
  enabled: boolean;
  /** Auto prefers Gemini Nano when Chrome offers it and falls back to WebLLM. */
  backend: 'auto' | BackendId;
  webllmModel: WebLlmModel;
}

const KEY = 'leaf.ai';   // the app's original name, like the other storage keys
const DEFAULTS: AiConfig = { enabled: true, backend: 'auto', webllmModel: 'Qwen3-1.7B' };

export function loadAiConfig(): AiConfig {
  try {
    const c = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } as AiConfig;
    if (!WEBLLM_MODELS.some((m) => m.id === c.webllmModel)) c.webllmModel = DEFAULTS.webllmModel;
    return c;
  } catch {
    return { ...DEFAULTS };
  }
}

/** Chooses and drives the on-device model used for quiz questions. */
export class Ai {
  config = loadAiConfig();
  readonly nano = new NanoBackend();
  readonly webllm = new WebLlmBackend(() => this.config.webllmModel);
  /** Development and tests only: `?ai=mock` swaps in a fake model. */
  readonly mock = new URLSearchParams(location.search).get('ai') === 'mock' ? new MockBackend() : null;
  private listeners = new Set<() => void>();

  save(patch: Partial<AiConfig>) {
    const modelChanged = patch.webllmModel && patch.webllmModel !== this.config.webllmModel;
    Object.assign(this.config, patch);
    localStorage.setItem(KEY, JSON.stringify(this.config));
    if (modelChanged) this.webllm.unload();
    this.changed();
  }

  /** Notified when the status may have changed (download progress, settings). */
  onChange(fn: () => void) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  changed() { for (const fn of this.listeners) fn(); }

  /** The backend in use: the chosen one, or for Auto the best one this device supports. */
  async backend(): Promise<AiBackend> {
    if (this.mock) return this.mock;
    if (this.config.backend === 'nano') return this.nano;
    if (this.config.backend === 'webllm') return this.webllm;
    const nano = await this.nano.status();
    return nano.state === 'unsupported' ? this.webllm : this.nano;
  }

  async status(): Promise<AiStatus> {
    return (await this.backend()).status();
  }

  /** True when questions can be written now without asking the reader to download anything. */
  async ready() {
    return this.config.enabled && (await this.status()).state === 'ready';
  }

  async prepare() {
    const b = await this.backend();
    const timer = setInterval(() => this.changed(), 400);
    try {
      await b.prepare(() => {});
    } finally {
      clearInterval(timer);
      this.changed();
    }
  }

  async json<T>(req: JsonRequest): Promise<T> {
    return (await this.backend()).json<T>(req);
  }

  async inputTokens() {
    return (await this.backend()).inputTokens;
  }

  async removeDownload() {
    await this.webllm.unload(true);
    this.changed();
  }
}
