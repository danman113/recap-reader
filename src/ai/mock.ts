import type { AiBackend, AiStatus, JsonRequest } from './types';

/**
 * Stand-in model for development and automated tests (`?ai=mock`). Returns well-formed answers
 * built from the passage itself, after a short delay, so the pipeline and quiz UI can be
 * exercised without downloading a real model.
 */
export class MockBackend implements AiBackend {
  readonly id = 'webllm' as const;
  readonly label = 'Mock model (testing)';
  readonly inputTokens = 1200;
  calls = 0;

  async status(): Promise<AiStatus> {
    return { backend: this.id, state: 'ready', detail: 'Mock model for testing.' };
  }

  async prepare() {}
  async unload() {}

  async json<T>(req: JsonRequest): Promise<T> {
    this.calls++;
    await new Promise((r) => setTimeout(r, 150));
    req.signal?.throwIfAborted();
    const props = (req.schema as { properties: Record<string, unknown> }).properties;
    if ('genre' in props) return { genre: /novel|chapter one|she said|he said/i.test(req.prompt) ? 'fiction' : 'nonfiction' } as T;
    const passage = /<<<\n([\s\S]*?)\n>>>/.exec(req.prompt)?.[1] ?? '';
    const n = Number(/Write (\d+) questions/.exec(req.prompt)?.[1] ?? 2);
    const sentences = passage.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.split(' ').length >= 6);
    const questions = sentences.slice(0, n).map((s, i) => {
      const words = s.replace(/[.!?]$/, '').split(' ');
      return {
        question: `Which of these does the book say about “${words.slice(0, 3).join(' ')}”?`,
        correct: words.slice(0, 12).join(' '),
        wrong: [`It is never mentioned (${i + 1}a)`, `The opposite is argued (${i + 1}b)`, `Only as a passing joke (${i + 1}c)`],
        quote: s,
      };
    });
    return { questions } as T;
  }
}
