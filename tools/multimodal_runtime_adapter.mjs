// tools/multimodal_runtime_adapter.mjs — 向量神经网(Embedding) + 开源扩散(ComfyUI) + LLM 三位一体真实 HTTP 适配器（原生 fetch，零 npm 依赖，不写盘）。
// 链路：Embedding 算连续距离刻度 → computeIntersectionProximity 判靠近/交点 → 编译并派发 ComfyUI 工作流（场态草图）；LLM 可选，仅用于把目标改写成扩散提示词。
import { computeIntersectionProximity } from '../core/field_to_chain_bridge.mjs';

const DIM = 16;
const trim = (u) => String(u ?? '').trim().replace(/\/+$/, '');
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** 离线回退：确定性 16 维字符/二元组特征投影 */
export function localEmbedding(text) {
  const v = new Array(DIM).fill(0); const s = String(text ?? '');
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    v[(c * 31 + i * 7) % DIM] += 1;
    v[(c + (s.charCodeAt(i + 1) || 0) * 17) % DIM] += 0.5;
  }
  return v;
}

/** 归一化余弦距离 (1-cos)/2 ∈ [0,1]；维度不等或零向量=1（最远） */
export function cosineDistance(a, b) {
  if (a.length !== b.length) return 1;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 1;
  return (1 - clamp(dot / Math.sqrt(na * nb), -1, 1)) / 2;
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const raw = await res.text(); let json = null;
  try { json = JSON.parse(raw); } catch { json = null; }
  return { ok: res.ok, status: res.status, json };
}

/** 一次请求嵌入多段文本；baseUrl 为空=本地回退；远端失败直接抛错，不静默降级 */
async function embedTexts({ baseUrl, model, apiKey = '' }, texts) {
  const base = trim(baseUrl);
  if (!base) return { mode: 'local_fallback', vectors: texts.map(localEmbedding) };
  const r = await postJson(`${base}/v1/embeddings`, { model, input: texts }, apiKey ? { authorization: `Bearer ${apiKey}` } : {});
  const rows = Array.isArray(r.json?.data) ? [...r.json.data].sort((x, y) => (x.index ?? 0) - (y.index ?? 0)) : [];
  if (!r.ok || rows.length !== texts.length || !rows.every((x) => Array.isArray(x.embedding))) throw new Error(`EMBEDDING_HTTP_FAILED:${r.status}`);
  return { mode: 'remote_embedding', vectors: rows.map((x) => x.embedding) };
}

export async function fetchEmbeddingDistance({ baseUrl, model, textA, textB, apiKey = '' } = {}) {
  const { mode, vectors } = await embedTexts({ baseUrl, model, apiKey }, [String(textA ?? ''), String(textB ?? '')]);
  return { ok: true, distance: cosineDistance(vectors[0], vectors[1]), mode };
}

/** 编译标准 ComfyUI API 工作流：Checkpoint → 多 LoRA 串联 → 正/负提示词 → KSampler → VAEDecode → SaveImage；负空间禁区进负提示词 */
export function buildComfyWorkflow({ prompt, negativePrompt = '', loras = [], steps = 20, cfg = 7.0, seed = 42, ckpt = 'sd_xl_base_1.0.safetensors', width = 1024, height = 1024 } = {}) {
  const w = { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } } };
  let model = ['1', 0]; let clip = ['1', 1];
  (Array.isArray(loras) ? loras : []).filter((l) => l && typeof l.name === 'string' && l.name).forEach((l, i) => {
    const id = String(10 + i); const s = clamp(Number.isFinite(l.weight) ? l.weight : 1, -2, 2);
    w[id] = { class_type: 'LoraLoader', inputs: { lora_name: l.name, strength_model: s, strength_clip: s, model, clip } };
    model = [id, 0]; clip = [id, 1];
  });
  w[2] = { class_type: 'CLIPTextEncode', inputs: { text: String(prompt ?? ''), clip } };
  w[3] = { class_type: 'CLIPTextEncode', inputs: { text: String(negativePrompt ?? ''), clip } };
  w[4] = { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } };
  w[5] = { class_type: 'KSampler', inputs: { model, positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed: Math.trunc(seed), steps: Math.max(1, Math.trunc(steps)), cfg, sampler_name: 'euler', scheduler: 'normal', denoise: 1 } };
  w[6] = { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } };
  w[7] = { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: 'newtype_field' } };
  return w;
}

export async function dispatchComfyDiffusion({ comfyUrl, workflow } = {}) {
  const base = trim(comfyUrl);
  if (!base) return { ok: false, promptId: null, workflow, reason: 'NO_COMFY_URL' };
  const r = await postJson(`${base}/prompt`, { prompt: workflow, client_id: 'newtype' });
  const promptId = typeof r.json?.prompt_id === 'string' ? r.json.prompt_id : null;
  return { ok: r.ok && promptId !== null, promptId, workflow, status: r.status };
}

async function refinePrompt(llmUrl, llmModel, goalText) {
  const base = trim(llmUrl);
  if (!base) return goalText;
  const r = await postJson(`${base}/v1/chat/completions`, { model: llmModel, messages: [{ role: 'system', content: 'Rewrite the goal as one concise text-to-image prompt. Output the prompt only.' }, { role: 'user', content: goalText }] });
  const t = r.json?.choices?.[0]?.message?.content;
  return r.ok && typeof t === 'string' && t.trim() ? t.trim() : goalText;
}

/** 三位一体一步：一次嵌入请求得到 goal/current/(previous)/各锚柱向量 → 距离轨迹 → 靠近/交点判定 → 以 cfg=5+4*距离 编译并派发 ComfyUI */
export async function runTriModalStep({ embeddingUrl, embeddingModel = 'nomic-embed-text', comfyUrl, llmUrl = '', llmModel = 'default', goalText, currentText, previousText = '', loras = [], negativePrompt = '', anchors = [], eps = 0.05 } = {}) {
  const list = (Array.isArray(anchors) ? anchors : []).filter((a) => a && typeof a.id === 'string' && typeof a.text === 'string');
  const hasPrev = typeof previousText === 'string' && previousText !== '';
  const texts = [goalText, currentText, ...(hasPrev ? [previousText] : []), ...list.map((a) => a.text)].map((s) => String(s ?? ''));
  const emb = await embedTexts({ baseUrl: embeddingUrl, model: embeddingModel }, texts);
  const [g, cur] = emb.vectors; const base = hasPrev ? 3 : 2;
  const frame = (v) => ({ distances: { goal: cosineDistance(g, v), ...Object.fromEntries(list.map((a, i) => [a.id, cosineDistance(emb.vectors[base + i], v)])) } });
  const trajectory = hasPrev ? [frame(emb.vectors[2]), frame(cur)] : [frame(cur)];
  const proximity = computeIntersectionProximity({ anchors: [{ id: 'goal' }, ...list.map((a) => ({ id: a.id }))], trajectory, eps });
  const distance = trajectory[trajectory.length - 1].distances.goal;
  const prompt = await refinePrompt(llmUrl, llmModel, String(goalText ?? ''));
  const workflow = buildComfyWorkflow({ prompt, negativePrompt, loras, cfg: 5 + 4 * distance });
  const dispatched = await dispatchComfyDiffusion({ comfyUrl, workflow });
  return { ok: dispatched.ok, embedding: { distance, mode: emb.mode }, proximity, workflow, promptId: dispatched.promptId, dispatched };
}
