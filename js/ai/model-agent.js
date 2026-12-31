import {
  BIND_TYPES,
  GAME_PHASES,
  HAND_TYPES,
  RANK_8,
  RANK_J,
  SPADE_3_ID,
  getEffectiveStrength,
  getRankIndex,
  getSuit,
  isJoker,
} from '../core/constants.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import { checkFoulFinish, detectCardEffects } from '../rules/rule-engine.js';
import {
  buildUnseenStats,
  generateLegalPlays,
  getActorSeatFromObs,
  getMinOpponentCount,
  getNextActiveSeat,
  getSuitsFromPlay,
  isEffectivelyReversed,
  isPlayBoss,
  sortCardsByStrength,
} from './ai-move-gen.js';
import { isCardFoulRisk, isLiveSpade3 } from './hand-analyzer.js';
import {
  analyzeHandStructure,
  evaluateHandValue,
  removeCardsFromHand,
} from './hand-evaluator.js';

export const CUSTOM_MODEL_PREFIX = 'model:';

export const MODEL_WEIGHT_SPECS = Object.freeze([
  Object.freeze({ key: 'turnReduction', labelJa: '残手数削減', min: 40, max: 360, defaultValue: 165, step: 5 }),
  Object.freeze({ key: 'cardsPlayedBonus', labelJa: '提出枚数ボーナス', min: 0, max: 90, defaultValue: 22, step: 2 }),
  Object.freeze({ key: 'leadStrengthPenalty', labelJa: '親時の強札消費抑制', min: 0, max: 40, defaultValue: 13, step: 1 }),
  Object.freeze({ key: 'followStrengthPenalty', labelJa: '追随時の強札消費抑制', min: 0, max: 40, defaultValue: 9, step: 1 }),
  Object.freeze({ key: 'jokerSinglePenalty', labelJa: 'ジョーカー単体温存', min: 0, max: 360, defaultValue: 175, step: 5 }),
  Object.freeze({ key: 'jokerWildPenalty', labelJa: 'ジョーカー混入温存', min: 0, max: 260, defaultValue: 92, step: 5 }),
  Object.freeze({ key: 'foulTrapPenalty', labelJa: '反則残りリスク回避', min: 0, max: 400, defaultValue: 210, step: 5 }),
  Object.freeze({ key: 'eightCutBonus', labelJa: '8切り評価', min: -60, max: 260, defaultValue: 65, step: 5 }),
  Object.freeze({ key: 'spade3KeepPenalty', labelJa: '生存♠3温存', min: 0, max: 160, defaultValue: 46, step: 2 }),
  Object.freeze({ key: 'revolutionSwing', labelJa: '革命評価倍率', min: 0, max: 1.8, defaultValue: 0.65, step: 0.05 }),
  Object.freeze({ key: 'elevenBackSwing', labelJa: '11バック評価倍率', min: 0, max: 1.2, defaultValue: 0.25, step: 0.05 }),
  Object.freeze({ key: 'skipReverseThreatBonus', labelJa: '5飛び/9リバ阻止', min: 0, max: 280, defaultValue: 120, step: 5 }),
  Object.freeze({ key: 'sevenTenDumpBonus', labelJa: '7渡し/10捨て活用', min: -40, max: 180, defaultValue: 60, step: 5 }),
  Object.freeze({ key: 'bindSynergyBonus', labelJa: '縛り誘導評価', min: -40, max: 140, defaultValue: 44, step: 2 }),
  Object.freeze({ key: 'pairBreakPenalty', labelJa: 'ペア崩し抑制', min: 0, max: 120, defaultValue: 30, step: 2 }),
  Object.freeze({ key: 'endgameUrgency', labelJa: '終盤阻止緊急度', min: 0, max: 220, defaultValue: 78, step: 4 }),
  Object.freeze({ key: 'bossFinishBonus', labelJa: 'ボス札勝ち筋加点', min: 0, max: 400, defaultValue: 220, step: 5 }),
  Object.freeze({ key: 'passThreshold', labelJa: '温存パス基準点', min: -80, max: 120, defaultValue: 18, step: 2 }),
]);

export const VALUE_WEIGHT_SPECS = Object.freeze([
  Object.freeze({ key: 'bias', labelJa: '切片', min: -2, max: 2, defaultValue: 0.1, step: 0.05 }),
  Object.freeze({ key: 'handCount', labelJa: '残枚数', min: -2, max: 0.5, defaultValue: -0.35, step: 0.05 }),
  Object.freeze({ key: 'turns', labelJa: '残手数', min: -2, max: 0.5, defaultValue: -0.55, step: 0.05 }),
  Object.freeze({ key: 'avgStrength', labelJa: '平均強さ', min: -1, max: 2, defaultValue: 0.25, step: 0.05 }),
  Object.freeze({ key: 'controls', labelJa: '制圧札', min: -0.5, max: 2, defaultValue: 0.35, step: 0.05 }),
  Object.freeze({ key: 'hasJoker', labelJa: 'ジョーカー所持', min: -0.5, max: 2, defaultValue: 0.3, step: 0.05 }),
]);

export const DEFAULT_MODEL_WEIGHTS = Object.freeze(
  Object.fromEntries(MODEL_WEIGHT_SPECS.map((s) => [s.key, s.defaultValue]))
);

export const DEFAULT_VALUE_WEIGHTS = Object.freeze(
  Object.fromEntries(VALUE_WEIGHT_SPECS.map((s) => [s.key, s.defaultValue]))
);

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function roundNice(v, step) {
  if (step >= 1) return Math.round(v);
  return Math.round(v * 1000) / 1000;
}

export function sanitizeModelWeights(raw) {
  const out = {};
  for (const spec of MODEL_WEIGHT_SPECS) {
    const val = raw && typeof raw === 'object' ? Number(raw[spec.key]) : NaN;
    out[spec.key] = Number.isFinite(val)
      ? roundNice(clamp(val, spec.min, spec.max), spec.step)
      : spec.defaultValue;
  }
  return out;
}

export function sanitizeValueWeights(raw) {
  const out = {};
  for (const spec of VALUE_WEIGHT_SPECS) {
    const val = raw && typeof raw === 'object' ? Number(raw[spec.key]) : NaN;
    out[spec.key] = Number.isFinite(val)
      ? roundNice(clamp(val, spec.min, spec.max), spec.step)
      : spec.defaultValue;
  }
  return out;
}

export function generateModelId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `mdl_${Date.now().toString(36)}_${rand}`;
}

export function createModelRecord({
  id = generateModelId(),
  name = 'カスタムAIモデル',
  algorithm = 'GA',
  generation = 0,
  episodesTrained = 0,
  ruleHash = '',
  weights = DEFAULT_MODEL_WEIGHTS,
  valueWeights = DEFAULT_VALUE_WEIGHTS,
  baselineEval = null,
  notes = '',
  createdAt = new Date().toISOString(),
  updatedAt = new Date().toISOString(),
} = {}) {
  const safeAlgo = ['GA', 'RL', 'MANUAL'].includes(algorithm) ? algorithm : 'MANUAL';
  return {
    schemaVersion: 1,
    id: String(id).slice(0, 80),
    name: String(name || 'カスタムAIモデル').trim().slice(0, 60) || 'カスタムAIモデル',
    algorithm: safeAlgo,
    generation: Math.max(0, Math.floor(Number(generation) || 0)),
    episodesTrained: Math.max(0, Math.floor(Number(episodesTrained) || 0)),
    ruleHash: String(ruleHash || '').slice(0, 120),
    weights: sanitizeModelWeights(weights),
    valueWeights: sanitizeValueWeights(valueWeights),
    baselineEval: baselineEval && typeof baselineEval === 'object'
      ? {
          games: Math.max(0, Math.floor(Number(baselineEval.games) || 0)),
          avgRank: Number.isFinite(Number(baselineEval.avgRank)) ? Number(Number(baselineEval.avgRank).toFixed(3)) : null,
          winRate: Number.isFinite(Number(baselineEval.winRate)) ? Number(Number(baselineEval.winRate).toFixed(4)) : null,
          lastRate: Number.isFinite(Number(baselineEval.lastRate)) ? Number(Number(baselineEval.lastRate).toFixed(4)) : null,
          opponent: String(baselineEval.opponent || '').slice(0, 80),
        }
      : null,
    notes: String(notes || '').slice(0, 400),
    createdAt,
    updatedAt,
  };
}

export function cloneModelRecord(model, overrides = {}) {
  return createModelRecord({
    ...model,
    ...overrides,
    weights: overrides.weights ?? { ...model.weights },
    valueWeights: overrides.valueWeights ?? { ...model.valueWeights },
    updatedAt: new Date().toISOString(),
  });
}

function gaussianSample(rng) {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export function mutateWeights(weights, sigma = 0.14, rng = Math.random) {
  const next = {};
  for (const spec of MODEL_WEIGHT_SPECS) {
    const base = Number.isFinite(Number(weights[spec.key])) ? Number(weights[spec.key]) : spec.defaultValue;
    const span = spec.max - spec.min;
    const delta = rng() < 0.7 ? gaussianSample(rng) * span * sigma : 0;
    next[spec.key] = roundNice(clamp(base + delta, spec.min, spec.max), spec.step);
  }
  return next;
}

export function mutateValueWeights(valueWeights, sigma = 0.08, rng = Math.random) {
  const next = {};
  for (const spec of VALUE_WEIGHT_SPECS) {
    const base = Number.isFinite(Number(valueWeights[spec.key])) ? Number(valueWeights[spec.key]) : spec.defaultValue;
    const span = spec.max - spec.min;
    const delta = gaussianSample(rng) * span * sigma;
    next[spec.key] = roundNice(clamp(base + delta, spec.min, spec.max), spec.step);
  }
  return next;
}

export function crossoverWeights(wA, wB, rng = Math.random) {
  const child = {};
  for (const spec of MODEL_WEIGHT_SPECS) {
    const a = Number.isFinite(Number(wA[spec.key])) ? Number(wA[spec.key]) : spec.defaultValue;
    const b = Number.isFinite(Number(wB[spec.key])) ? Number(wB[spec.key]) : spec.defaultValue;
    const alpha = rng() < 0.5 ? (rng() < 0.5 ? 0 : 1) : rng();
    child[spec.key] = roundNice(clamp(a * alpha + b * (1 - alpha), spec.min, spec.max), spec.step);
  }
  return child;
}

/**
 * RL用の正規化特徴ベクトル（公開情報・自分の手札のみ）。
 */
export function extractHandFeatures(hand, rules, isReversed) {
  const st = analyzeHandStructure(hand, rules, isReversed);
  return {
    bias: 1,
    handCount: clamp(hand.length / 13, 0, 1.5),
    turns: clamp(st.turns / 10, 0, 1.5),
    avgStrength: clamp(st.avgStrength / 12, 0, 1.2),
    controls: clamp(st.strongControls / 6, 0, 1.5),
    hasJoker: st.hasJoker ? 1 : 0,
  };
}

export function estimateStateValue(features, valueWeights) {
  const vw = sanitizeValueWeights(valueWeights);
  let sum = 0;
  for (const spec of VALUE_WEIGHT_SPECS) {
    sum += (features[spec.key] ?? 0) * vw[spec.key];
  }
  return Math.tanh(sum);
}

export function updateValueWeightsMc(valueWeights, featureList, finalReward, lr = 0.03) {
  const vw = sanitizeValueWeights(valueWeights);
  if (!Array.isArray(featureList) || featureList.length === 0) return vw;
  const gamma = 0.96;
  const n = featureList.length;
  const grad = {};
  for (const spec of VALUE_WEIGHT_SPECS) grad[spec.key] = 0;

  for (let i = 0; i < n; i += 1) {
    const f = featureList[i];
    const target = finalReward * Math.pow(gamma, n - 1 - i);
    const pred = estimateStateValue(f, vw);
    const err = clamp(target - pred, -1.5, 1.5);
    const deriv = 1 - pred * pred;
    for (const spec of VALUE_WEIGHT_SPECS) {
      grad[spec.key] += err * deriv * (f[spec.key] ?? 0);
    }
  }

  for (const spec of VALUE_WEIGHT_SPECS) {
    const avgG = clamp(grad[spec.key] / n, -1, 1);
    vw[spec.key] = roundNice(clamp(vw[spec.key] + lr * avgG, spec.min, spec.max), spec.step);
  }
  return vw;
}

function chooseModelRemovalCards(hand, count, obs, w) {
  const k = Math.max(0, Math.min(count, hand.length));
  if (k === 0) return [];
  if (k === hand.length) return hand.slice();

  const rules = obs.rules;
  const isReversed = isEffectivelyReversed(obs);
  const liveSpade3 = isLiveSpade3(rules, obs.discardPile ?? [], obs.field);

  const scoreDrop = (chosen) => {
    const rem = removeCardsFromHand(hand, chosen);
    let score = evaluateHandValue(rem, rules, isReversed);
    for (const c of chosen) {
      if (isJoker(c)) score -= Math.max(250, w.jokerSinglePenalty * 2.5);
      else {
        const r = getRankIndex(c);
        const eff = getEffectiveStrength(r, isReversed);
        if (eff === 12) score -= 220;
        if (eff === 11) score -= 115;
        if (r === RANK_8 && rules?.eightCut) score -= Math.max(40, w.eightCutBonus);
        if (c === SPADE_3_ID && liveSpade3) score -= Math.max(40, w.spade3KeepPenalty * 2);
      }
    }
    return score;
  };

  if (k <= 2 && hand.length <= 15) {
    let best = null;
    let bestScore = -Infinity;
    if (k === 1) {
      for (let i = 0; i < hand.length; i += 1) {
        const s = scoreDrop([hand[i]]);
        if (s > bestScore) { bestScore = s; best = [hand[i]]; }
      }
    } else {
      for (let i = 0; i < hand.length; i += 1) {
        for (let j = i + 1; j < hand.length; j += 1) {
          const s = scoreDrop([hand[i], hand[j]]);
          if (s > bestScore) { bestScore = s; best = [hand[i], hand[j]]; }
        }
      }
    }
    if (best) return best;
  }

  let pool = hand.slice();
  const picked = [];
  while (picked.length < k && pool.length > 0) {
    let bestCard = pool[0];
    let bestScore = -Infinity;
    for (const c of pool) {
      const s = scoreDrop([c]);
      if (s > bestScore) { bestScore = s; bestCard = c; }
    }
    picked.push(bestCard);
    pool = removeCardsFromHand(pool, [bestCard]);
  }
  return picked.length === k ? picked : sortCardsByStrength(hand, isReversed, rules).slice(0, k);
}

function scorePlayWithModel(play, obs, seat, w, vw, unseenStats) {
  const rules = obs.rules;
  const isReversed = isEffectivelyReversed(obs);
  const hand = obs.myHand;
  const remaining = removeCardsFromHand(hand, play.cards);
  const effects = detectCardEffects(play, play.isSpade3Return, rules);
  const nextReversed = effects.triggersRevolution
    ? !isReversed
    : effects.triggersElevenBack
      ? !isReversed
      : isReversed;

  if (remaining.length === 0) {
    const foul = checkFoulFinish(play, effects, isReversed, rules);
    return foul.isFoul ? -20000 : 25000;
  }

  const before = analyzeHandStructure(hand, rules, isReversed);
  const after = analyzeHandStructure(remaining, rules, nextReversed);
  const minOpp = getMinOpponentCount(obs.playerMeta, seat);
  const isEndgameDanger = minOpp <= 2;
  const isMidLate = minOpp <= 4;
  const playStrength = Number.isFinite(play.strength) ? Math.min(14, play.strength) : 6;

  let score = 0;
  score += (before.turns - after.turns) * w.turnReduction;
  score += play.cards.length * w.cardsPlayedBonus;
  score -= playStrength * (obs.field ? w.followStrengthPenalty : w.leadStrengthPenalty);

  if (play.isPureJoker && !isEndgameDanger && after.turns > 1) {
    score -= obs.field ? w.jokerSinglePenalty : w.jokerSinglePenalty * 1.25;
  } else if (play.usesJokerAsWild && !effects.triggersRevolution && !isEndgameDanger && hand.length > 4) {
    score -= w.jokerWildPenalty;
  }

  if (remaining.length === 1) {
    score += isCardFoulRisk(remaining[0], nextReversed, rules) ? -w.foulTrapPenalty : 48;
  }

  const liveSpade3 = isLiveSpade3(rules, obs.discardPile ?? [], obs.field);

  if (effects.triggersEightCut) {
    if (after.turns <= 2 || isEndgameDanger) score += w.eightCutBonus * 2.2;
    else if (!obs.field && before.weakSingles <= 1) score -= w.eightCutBonus * 0.55;
    else score += w.eightCutBonus;
  }

  if (effects.triggersSpade3Return) {
    score += isEndgameDanger ? 265 : 195;
  } else if (play.type === HAND_TYPES.SINGLE && play.isSpade3 && liveSpade3) {
    if (unseenStats.jokerCount > 0 && !isEndgameDanger) {
      score -= obs.field ? w.spade3KeepPenalty : w.spade3KeepPenalty * 0.55;
    }
  }

  if (effects.triggersRevolution) {
    const revEval = evaluateHandValue(remaining, rules, !isReversed);
    const keepEval = evaluateHandValue(remaining, rules, isReversed);
    score += (revEval - keepEval) * w.revolutionSwing;
    score += after.avgStrength >= 6.5 ? 70 : -110;
  }

  if (effects.triggersElevenBack) {
    const backEval = evaluateHandValue(remaining, rules, !isReversed);
    const keepEval = evaluateHandValue(remaining, rules, isReversed);
    score += (backEval - keepEval) * w.elevenBackSwing;
  }

  const statuses = obs.playerMeta.map((p) => p?.status ?? PLAYER_STATUS.ACTIVE);
  const nextSeat = getNextActiveSeat(statuses, seat, obs.direction ?? 1, 1);
  if (effects.fiveSkipCount > 0 && nextSeat >= 0 && obs.playerMeta[nextSeat]?.handCount <= 2) {
    score += w.skipReverseThreatBonus;
  }
  if (effects.triggersNineReverse && nextSeat >= 0 && obs.playerMeta[nextSeat]?.handCount <= 2) {
    score += w.skipReverseThreatBonus * 0.8;
  }

  if (effects.sevenPassCount > 0) {
    score += after.weakSingles > 0 ? w.sevenTenDumpBonus * Math.min(effects.sevenPassCount, after.weakSingles) : -24;
  }
  if (effects.tenDiscardCount > 0) {
    score += after.weakSingles > 0 ? w.sevenTenDumpBonus * 1.1 * Math.min(effects.tenDiscardCount, after.weakSingles) : -20;
  }

  if (obs.field && rules?.bind && obs.bindState?.type === BIND_TYPES.NONE) {
    const fieldSuits = getSuitsFromPlay(obs.field);
    const moveSuits = getSuitsFromPlay(play);
    if (fieldSuits.length > 0 && fieldSuits.length === moveSuits.length && fieldSuits.every((s, i) => s === moveSuits[i])) {
      const remSameSuit = remaining.filter((c) => !isJoker(c) && moveSuits.includes(getSuit(c))).length;
      score += remSameSuit >= 2 ? w.bindSynergyBonus : -14;
    }
  }

  if (play.type === HAND_TYPES.SINGLE && !play.isPureJoker && play.cards[0] !== SPADE_3_ID) {
    const r = getRankIndex(play.cards[0]);
    if (before.rankCounts[r] === 2) score -= w.pairBreakPenalty;
    else if (before.rankCounts[r] >= 3) score -= w.pairBreakPenalty * 1.9;
    if (r === RANK_J && rules?.elevenBack && !effects.triggersElevenBack) score -= 8;
  }

  if (isEndgameDanger && obs.field) {
    score += w.endgameUrgency + playStrength * 4;
  } else if (!isMidLate && obs.field && playStrength >= 11 && after.turns >= 3) {
    score -= 68;
  }

  if (isPlayBoss(play, unseenStats, obs)) {
    if (after.turns <= 1 && !isCardFoulRisk(remaining[0], nextReversed, rules)) {
      score += w.bossFinishBonus;
    } else if (isEndgameDanger && obs.field) {
      score += w.bossFinishBonus * 0.55;
    } else if (!obs.field && after.turns >= 2) {
      score -= 44;
    }
  }

  // RL軽量価値関数による微調整
  if (vw) {
    const remFeat = extractHandFeatures(remaining, rules, nextReversed);
    score += estimateStateValue(remFeat, vw) * 45;
  }

  return score;
}

/**
 * 学習済みAIモデルを用いて行動を決定（完全公平・公開情報のみ）。
 */
export function chooseModelAction(observation, model) {
  const seat = getActorSeatFromObs(observation);
  const w = sanitizeModelWeights(model?.weights);
  const vw = sanitizeValueWeights(model?.valueWeights);

  if (observation.phase === GAME_PHASES.EXCHANGING) {
    const task = observation.exchangeInfo?.myRequiredTask;
    if (!task) return null;
    return {
      type: 'EXCHANGE',
      seat,
      cards: chooseModelRemovalCards(observation.myHand, task.count, observation, w),
    };
  }

  if (observation.phase === GAME_PHASES.WAITING_PENDING) {
    const pending = observation.pendingAction;
    if (!pending || !pending.canAct) return null;
    return {
      type: pending.type,
      seat,
      cards: chooseModelRemovalCards(observation.myHand, pending.requiredCount, observation, w),
    };
  }

  if (observation.phase !== GAME_PHASES.PLAYING || observation.turnSeat !== seat) {
    return null;
  }

  const legalPlays = generateLegalPlays(
    observation.myHand,
    observation.field,
    observation.bindState,
    observation.rules,
    { isRevolution: observation.isRevolution, is11Back: observation.is11Back }
  );
  if (legalPlays.length === 0) return { type: 'PASS', seat };

  const unseenStats = buildUnseenStats(observation);
  let bestPlay = legalPlays[0];
  let bestScore = -Infinity;

  for (const play of legalPlays) {
    const sc = scorePlayWithModel(play, observation, seat, w, vw, unseenStats);
    if (sc > bestScore) {
      bestScore = sc;
      bestPlay = play;
    }
  }

  if (observation.field) {
    const minOpp = getMinOpponentCount(observation.playerMeta, seat);
    const passVal =
      minOpp <= 1 ? -280 : minOpp <= 2 ? -145 : observation.field.owner === seat ? -65 : w.passThreshold;
    if (passVal > bestScore) {
      return { type: 'PASS', seat };
    }
  }

  const action = { type: 'PLAY', seat, cards: bestPlay.cards.slice() };
  if (bestPlay.type === HAND_TYPES.STAIRCASE && Number.isInteger(bestPlay.startRank)) {
    action.preferredStartRank = bestPlay.startRank;
  }
  return action;
}
