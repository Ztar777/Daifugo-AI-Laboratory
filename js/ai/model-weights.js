export const DEFAULT_MODEL_WEIGHTS = Object.freeze({
  turnWeight: 1.0,           // 残手数削減の重視度
  handSizeWeight: 1.0,       // 手札枚数削減の重視度
  weakSingleWeight: 1.0,     // 弱い孤立札の処理優先度
  strengthWeight: 1.0,       // 序盤に強い札を温存する度合い
  controlWeight: 1.0,        // 場取り札（2・A・8・JK）の価値
  jokerHoldWeight: 1.0,      // ジョーカー温存度
  eightCutWeight: 1.0,       // 8切りの積極性
  revolutionWeight: 1.0,     // 革命を狙う／発動する積極性
  bindWeight: 1.0,           // 縛り誘導の積極性
  endgameAggression: 1.0,    // 終盤（相手残り2枚以下）の阻止積極性
  pairProtectWeight: 1.0,    // ペア・トリプルを崩さない度合い
  passThreshold: 0.0,        // パス判断のしきい値バイアス（-40〜+40）
});

export const WEIGHT_SPECS = Object.freeze([
  Object.freeze({ key: 'turnWeight', label: '残手数短縮', min: 0.3, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'handSizeWeight', label: '枚数消化', min: 0.3, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'weakSingleWeight', label: '弱単体処理', min: 0.3, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'strengthWeight', label: '強札温存', min: 0.3, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'controlWeight', label: '場取り制御', min: 0.3, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'jokerHoldWeight', label: 'JK温存度', min: 0.2, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'eightCutWeight', label: '8切り積極性', min: 0.2, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'revolutionWeight', label: '革命積極性', min: 0.2, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'bindWeight', label: '縛り誘導', min: 0.2, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'endgameAggression', label: '終盤阻止力', min: 0.4, max: 2.5, step: 0.05 }),
  Object.freeze({ key: 'pairProtectWeight', label: 'ペア保護', min: 0.2, max: 2.2, step: 0.05 }),
  Object.freeze({ key: 'passThreshold', label: 'パス判断値', min: -40, max: 40, step: 2 }),
]);

const SPEC_MAP = new Map(WEIGHT_SPECS.map((s) => [s.key, s]));

export function clampWeightValue(key, val) {
  const spec = SPEC_MAP.get(key);
  if (!spec) return val;
  const num = Number(val);
  if (!Number.isFinite(num)) return DEFAULT_MODEL_WEIGHTS[key];
  return Math.max(spec.min, Math.min(spec.max, Number(num.toFixed(4))));
}

export function normalizeModelWeights(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const spec of WEIGHT_SPECS) {
    out[spec.key] =
      src[spec.key] !== undefined
        ? clampWeightValue(spec.key, src[spec.key])
        : DEFAULT_MODEL_WEIGHTS[spec.key];
  }
  return out;
}

export function createModelId() {
  const rand = Math.random().toString(36).slice(2, 7);
  return `mdl_${Date.now()}_${rand}`;
}

export function createAiModelRecord(input = {}) {
  const now = new Date().toISOString();
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : createModelId(),
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 48) : 'Trained AI',
    algorithm: typeof input.algorithm === 'string' ? input.algorithm : 'GA',
    generation: Number.isInteger(input.generation) && input.generation >= 0 ? input.generation : 1,
    episodes: Number.isInteger(input.episodes) && input.episodes >= 0 ? input.episodes : 0,
    winRate: Number.isFinite(Number(input.winRate)) ? Number(Number(input.winRate).toFixed(4)) : 0,
    avgRank: Number.isFinite(Number(input.avgRank)) ? Number(Number(input.avgRank).toFixed(3)) : 2.5,
    sparringLevel: typeof input.sparringLevel === 'string' ? input.sparringLevel : 'Hard',
    weights: normalizeModelWeights(input.weights),
    notes: typeof input.notes === 'string' ? input.notes.slice(0, 240) : '',
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : now,
    updatedAt: now,
  };
}

/**
 * 書き込み前にAIモデルのJSON構造と全パラメータ範囲を検証する。
 */
export function validateAiModel(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { valid: false, reason: 'モデルデータがオブジェクト形式ではありません。' };
  }
  if (typeof candidate.name !== 'string' || candidate.name.trim().length === 0) {
    return { valid: false, reason: 'モデル名（name）が空か文字列ではありません。' };
  }
  if (!candidate.weights || typeof candidate.weights !== 'object' || Array.isArray(candidate.weights)) {
    return { valid: false, reason: '重みパラメータ（weights）が欠落しています。' };
  }
  for (const spec of WEIGHT_SPECS) {
    const v = candidate.weights[spec.key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return { valid: false, reason: `重み「${spec.key}」が有効な数値ではありません。` };
    }
    if (v < spec.min - 0.001 || v > spec.max + 0.001) {
      return {
        valid: false,
        reason: `重み「${spec.key}」の値（${v}）が許容範囲（${spec.min}〜${spec.max}）外です。`,
      };
    }
  }
  return { valid: true, reason: null };
}

function gaussianLike(rng) {
  return (rng() + rng() + rng() - 1.5) * 0.9;
}

export function mutateWeights(weights, rng, mutationRate = 0.35, sigma = 0.16) {
  const base = normalizeModelWeights(weights);
  const next = { ...base };
  for (const spec of WEIGHT_SPECS) {
    if (rng() > mutationRate) continue;
    const span = spec.max - spec.min;
    const delta = gaussianLike(rng) * sigma * (span * 0.32);
    next[spec.key] = clampWeightValue(spec.key, base[spec.key] + delta);
  }
  return next;
}

export function crossoverWeights(parentA, parentB, rng) {
  const a = normalizeModelWeights(parentA);
  const b = normalizeModelWeights(parentB);
  const child = {};
  for (const spec of WEIGHT_SPECS) {
    const r = rng();
    if (r < 0.45) child[spec.key] = a[spec.key];
    else if (r < 0.9) child[spec.key] = b[spec.key];
    else child[spec.key] = clampWeightValue(spec.key, (a[spec.key] + b[spec.key]) / 2);
  }
  return child;
}

/**
 * 強化学習（CEM / 方策勾配近似）用の重み更新。
 * 摂動サンプル群とそれぞれの正規化報酬から期待勾配方向へステップ更新する。
 */
export function updateWeightsByPolicyGradient(meanWeights, samples, learningRate = 0.18) {
  const base = normalizeModelWeights(meanWeights);
  if (!Array.isArray(samples) || samples.length === 0) return base;

  const rewards = samples.map((s) => s.reward);
  const meanR = rewards.reduce((acc, v) => acc + v, 0) / rewards.length;
  const variance =
    rewards.reduce((acc, v) => acc + (v - meanR) * (v - meanR), 0) / rewards.length;
  const stdR = Math.sqrt(variance);
  if (stdR < 1e-6) return base;

  const next = { ...base };
  for (const spec of WEIGHT_SPECS) {
    const span = spec.max - spec.min;
    let grad = 0;
    for (const s of samples) {
      const adv = (s.reward - meanR) / stdR;
      const diff = (s.weights[spec.key] - base[spec.key]) / (span * 0.25);
      grad += adv * diff;
    }
    grad /= samples.length;
    const step = learningRate * grad * (span * 0.14);
    next[spec.key] = clampWeightValue(spec.key, base[spec.key] + step);
  }
  return next;
}
