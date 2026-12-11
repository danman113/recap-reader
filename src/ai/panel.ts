import { WEBLLM_MODELS, type Ai, type AiConfig } from './index';

/** "Quizzes" section of the settings sheet: on/off, model choice, download and status. */
export function mountAiPanel(el: HTMLElement, ai: Ai): () => void {
  const c = ai.config;
  const seg = (items: [AiConfig['backend'], string][]) =>
    `<div class="seg" data-ai-backend>${items.map(([v, l]) => `<button data-v="${v}" class="${v === c.backend ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  el.innerHTML = `
    <h3 class="set-h">Quizzes</h3>
    <div class="row"><label>Questions</label><input class="switch" type="checkbox" data-ai-enabled ${c.enabled ? 'checked' : ''}
      aria-label="Write quiz questions while reading"></div>
    <div class="row"><label>Model</label>${seg([['auto', 'Auto'], ['nano', 'Nano'], ['webllm', 'WebLLM']])}</div>
    <div class="row" data-ai-model-row><label>WebLLM model</label>
      <select class="ai-select" data-ai-model>${WEBLLM_MODELS.map((m) =>
        `<option value="${m.id}" ${m.id === c.webllmModel ? 'selected' : ''}>${m.label} · ${m.size}${m.note ? ` · ${m.note}` : ''}</option>`).join('')}
      </select></div>
    <div class="ai-status" role="status">
      <span class="ai-dot"></span>
      <div class="ai-text"><b></b><span></span><div class="ai-bar" hidden><i></i></div></div>
      <button class="ai-btn" hidden>Download</button>
    </div>
    <p class="ai-note">Questions are written on this device. Nothing you read leaves it.</p>
    <button class="ai-remove" hidden>Remove downloaded model</button>
  `;
  const $ = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const btn = $<HTMLButtonElement>('.ai-btn');
  let alive = true;

  const refresh = async () => {
    const backend = await ai.backend();
    const st = await backend.status();
    if (!alive) return;
    const label = backend.id === 'nano' ? 'Gemini Nano' : WEBLLM_MODELS.find((m) => m.id === ai.config.webllmModel)!.label;
    $('.ai-status').dataset.state = st.state;
    $('.ai-text b').textContent = ai.config.backend === 'auto' ? `Auto: ${label}` : label;
    $('.ai-text span').textContent = st.detail;
    const bar = $('.ai-bar');
    bar.hidden = st.state !== 'loading';
    ($('.ai-bar i') as HTMLElement).style.width = `${Math.round((st.progress ?? 0) * 100)}%`;
    btn.hidden = st.state !== 'download';
    // WebLLM settings only matter when WebLLM is (or may be) the one in use.
    $('[data-ai-model-row]').hidden = backend.id !== 'webllm';
    $('.ai-remove').hidden = !(backend.id === 'webllm' && st.state === 'ready');
  };

  $('[data-ai-enabled]').addEventListener('change', (e) => ai.save({ enabled: (e.target as HTMLInputElement).checked }));
  el.querySelectorAll<HTMLButtonElement>('[data-ai-backend] button').forEach((b) => b.addEventListener('click', () => {
    ai.save({ backend: b.dataset.v as AiConfig['backend'] });
    el.querySelectorAll('[data-ai-backend] button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  $<HTMLSelectElement>('[data-ai-model]').addEventListener('change', (e) => ai.save({ webllmModel: (e.target as HTMLSelectElement).value as AiConfig['webllmModel'] }));
  btn.addEventListener('click', () => {
    btn.hidden = true;
    ai.prepare().catch((err) => {
      $('.ai-text span').textContent = `Download failed: ${(err as Error).message}`;
    });
    refresh();
  });
  $('.ai-remove').addEventListener('click', async () => {
    if (!confirm('Remove the downloaded model from this device? Questions already written are kept.')) return;
    await ai.removeDownload();
  });

  const off = ai.onChange(refresh);
  refresh();
  return () => { alive = false; off(); };
}
