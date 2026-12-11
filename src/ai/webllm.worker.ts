// Hosts WebLLM off the main thread: page turns stay smooth while a model loads or generates, and
// the main bundle never includes the (large) library. Speaks a small request/response protocol.
import { CreateMLCEngine, deleteModelAllInfoInCache, hasModelInCache, type MLCEngine } from '@mlc-ai/web-llm';

export interface ChatRequest { system: string; prompt: string; schema: string; temperature: number }

export type WorkerRequest =
  | { id: number; op: 'cached'; model: string }
  | { id: number; op: 'load'; model: string }
  | { id: number; op: 'chat'; req: ChatRequest }
  | { id: number; op: 'interrupt' }
  | { id: number; op: 'unload' }
  | { id: number; op: 'delete'; model: string };

export type WorkerMessage =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }
  | { progress: number; text: string };

let engine: MLCEngine | undefined;
let loaded: string | undefined;

const post = (m: WorkerMessage) => (self as unknown as Worker).postMessage(m);

async function handle(m: WorkerRequest): Promise<unknown> {
  switch (m.op) {
    case 'cached':
      return hasModelInCache(m.model);
    case 'load':
      if (engine && loaded === m.model) return true;
      await engine?.unload();
      engine = undefined;
      loaded = undefined;
      engine = await CreateMLCEngine(m.model, { initProgressCallback: (r) => post({ progress: r.progress, text: r.text }) });
      loaded = m.model;
      return true;
    case 'chat': {
      if (!engine) throw new Error('No model loaded');
      const reply = await engine.chat.completions.create({
        messages: [{ role: 'system', content: m.req.system }, { role: 'user', content: m.req.prompt }],
        temperature: m.req.temperature,
        max_tokens: 900,
        response_format: { type: 'json_object', schema: m.req.schema },
        // Qwen3 would otherwise reason at length before answering.
        extra_body: { enable_thinking: false },
      });
      return reply.choices[0]?.message?.content ?? '';
    }
    case 'interrupt':
      engine?.interruptGenerate();
      return true;
    case 'unload':
      await engine?.unload();
      engine = undefined;
      loaded = undefined;
      return true;
    case 'delete':
      await deleteModelAllInfoInCache(m.model);
      return true;
  }
}

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const m = e.data;
  try {
    post({ id: m.id, ok: true, result: await handle(m) });
  } catch (err) {
    post({ id: m.id, ok: false, error: (err as Error)?.message ?? String(err) });
  }
};
