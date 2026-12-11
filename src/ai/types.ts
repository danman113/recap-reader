/** On-device language models used to write quiz questions. */

export type BackendId = 'nano' | 'webllm';

export type AiState =
  /** Ready to run now. */
  | 'ready'
  /** Can run once the model is downloaded (needs a tap: browsers require a user gesture). */
  | 'download'
  /** Downloading or loading. */
  | 'loading'
  /** Not supported on this device or browser. */
  | 'unsupported';

export interface AiStatus {
  backend: BackendId;
  state: AiState;
  /** Human-readable detail, e.g. why it is unsupported or how big the download is. */
  detail: string;
  /** 0 to 1 while loading. */
  progress?: number;
}

export interface JsonRequest {
  system: string;
  prompt: string;
  /** JSON Schema the reply must match. */
  schema: object;
  temperature?: number;
  signal?: AbortSignal;
}

export interface AiBackend {
  readonly id: BackendId;
  readonly label: string;
  /** Rough input budget in tokens for one request (prompt plus source text). */
  readonly inputTokens: number;
  status(): Promise<AiStatus>;
  /** Download and load the model. Call from a user gesture the first time. */
  prepare(onProgress?: (progress: number, text: string) => void): Promise<void>;
  /** Runs one request and returns the parsed JSON reply. */
  json<T>(req: JsonRequest): Promise<T>;
  /** Frees memory (and, with `forget`, the downloaded model). */
  unload(forget?: boolean): Promise<void>;
}

export class AiUnavailable extends Error {}
