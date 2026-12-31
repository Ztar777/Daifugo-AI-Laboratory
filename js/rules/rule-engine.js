import {
  BIND_TYPES,
  CLASS_ORDER_BY_COUNT,
  DIAMOND_3_ID,
  HAND_TYPES,
  PLAYER_CLASSES,
  RANK_10,
  RANK_2,
  RANK_3,
  RANK_5,
  RANK_7,
  RANK_8,
  RANK_9,
  RANK_J,
  isEffectiveReversed,
} from '../core/constants.js';

export const DEFAULT_RULES = Object.freeze({
  revolution: true,
  staircaseRevolution: false,
  eightCut: true,
  elevenBack: true,
  spade3Return: true,
  bind: true,
  gekiBind: false,
  staircase: true,
  staircaseWrap: false,
  fiveSkip: false,
  fiveSkipStack: false,
  sevenPass: false,
  tenDiscard: false,
  nineReverse: false,
  nineReverseStack: false,
  miyakoOchi: true,
  foulFinish: Object.freeze({
    enabled: true,
    onJoker: true,
    onEight: true,
    onSpade3: true,
    onStrongest: true,
  }),
  joker: Object.freeze({
    count: 1,
    allowAsSingle: true,
    allowInPair: true,
    allowInStaircase: true,
    jokerBeatsAllInRevolution: true,
    ignoresBind: true,
  }),
  exchange: Object.freeze({
    enabled: true,
    daifugoToDaihinmin: 2,
    fugoToHinmin: 1,
    jokerAlwaysStrongest: true,
  }),
  session: Object.freeze({
    playerCount: 4,
    roundsPerSession: 5,
    firstRoundStarter: 'DIAMOND_3',
    subsequentRoundStarter: 'DAIHINMIN',
  }),
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepClone(value) {
  if (Array.isArray(value)) return value.map(deepClone);
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepClone(v);
    }
    return out;
  }
  return value;
}

function deepMerge(base, override) {
  const result = deepClone(base);
  if (!isPlainObject(override)) return result;
  for (const [key, val] of Object.entries(override)) {
    if (isPlainObject(val) && isPlainObject(result[key])) {
      result[key] = deepMerge(result[key], val);
    } else if (val !== undefined) {
      result[key] = deepClone(val);
    }
  }
  return result;
}

function clampInt(value, min, max, fallback) {
  if (!Number.isInteger(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

/**
 * 外部やUIから渡された不完全なルール設定をデフォルト値と安全にマージ・正規化する。
 */
export function normalizeRules(inputRules = {}) {
  const merged = deepMerge(DEFAULT_RULES, inputRules);

  merged.revolution = Boolean(merged.revolution);
  merged.staircaseRevolution = Boolean(merged.staircaseRevolution);
  merged.eightCut = Boolean(merged.eightCut);
  merged.elevenBack = Boolean(merged.elevenBack);
  merged.spade3Return = Boolean(merged.spade3Return);
  merged.bind = Boolean(merged.bind);
  merged.gekiBind = Boolean(merged.gekiBind);
  merged.staircase = Boolean(merged.staircase);
  merged.staircaseWrap = false; // Phase 2時点では K-A-2 循環は非対応
  merged.fiveSkip = Boolean(merged.fiveSkip);
  merged.fiveSkipStack = Boolean(merged.fiveSkipStack);
  merged.sevenPass = Boolean(merged.sevenPass);
  merged.tenDiscard = Boolean(merged.tenDiscard);
  merged.nineReverse = Boolean(merged.nineReverse);
  merged.nineReverseStack = Boolean(merged.nineReverseStack);
  merged.miyakoOchi = Boolean(merged.miyakoOchi);

  merged.foulFinish.enabled = Boolean(merged.foulFinish.enabled);
  merged.foulFinish.onJoker = Boolean(merged.foulFinish.onJoker);
  merged.foulFinish.onEight = Boolean(merged.foulFinish.onEight);
  merged.foulFinish.onSpade3 = Boolean(merged.foulFinish.onSpade3);
  merged.foulFinish.onStrongest = Boolean(merged.foulFinish.onStrongest);

  merged.joker.count = clampInt(merged.joker.count, 0, 1, 1);
  merged.joker.allowAsSingle = Boolean(merged.joker.allowAsSingle);
  merged.joker.allowInPair = Boolean(merged.joker.allowInPair);
  merged.joker.allowInStaircase = Boolean(merged.joker.allowInStaircase);
  merged.joker.jokerBeatsAllInRevolution = Boolean(merged.joker.jokerBeatsAllInRevolution);
  merged.joker.ignoresBind = Boolean(merged.joker.ignoresBind);

  merged.exchange.enabled = Boolean(merged.exchange.enabled);
  merged.exchange.daifugoToDaihinmin = clampInt(merged.exchange.daifugoToDaihinmin, 0, 3, 2);
  merged.exchange.fugoToHinmin = clampInt(merged.exchange.fugoToHinmin, 0, 2, 1);
  merged.exchange.jokerAlwaysStrongest = Boolean(merged.exchange.jokerAlwaysStrongest);

  merged.session.playerCount = merged.session.playerCount === 5 ? 5 : 4;
  merged.session.roundsPerSession = clampInt(merged.session.roundsPerSession, 0, 100, 5);
  merged.session.firstRoundStarter =
    merged.session.firstRoundStarter === 'SEAT_0' ? 'SEAT_0' : 'DIAMOND_3';
  merged.session.subsequentRoundStarter =
    merged.session.subsequentRoundStarter === 'DIAMOND_3' ? 'DIAMOND_3' : 'DAIHINMIN';

  return merged;
}

/**
 * default-rules.json のプリセット定義から正規化ルールを生成する。
 */
export function applyPreset(rulesConfig, presetKey) {
  const baseRules = rulesConfig?.rules ?? DEFAULT_RULES;
  const preset = rulesConfig?.presets?.[presetKey];
  if (!preset || !isPlainObject(preset.overrides)) {
    return normalizeRules(baseRules);
  }
  return normalizeRules(deepMerge(baseRules, preset.overrides));
}

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * ルール構成の識別用ハッシュ（統計・対戦履歴の分類に使用）。
 */
export function computeRuleHash(rules) {
  const text = stableStringify(normalizeRules(rules));
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `r_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function createEmptyBindState() {
  return { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
}

function hasDeterministicSuits(hand) {
  if (!hand || !Array.isArray(hand.suits) || hand.suits.length === 0) return false;
  if (hand.type === HAND_TYPES.GROUP) {
    return hand.suits.length === hand.count;
  }
  return hand.suits.length === 1;
}

function areSuitListsEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function getBindAnchorRank(hand) {
  if (!hand || hand.isPureJoker) return null;
  return hand.type === HAND_TYPES.STAIRCASE ? hand.startRank : hand.baseRank;
}

/**
 * 場の直前提出と今回の提出から、次の縛り・激縛り状態を算出する。
 */
export function evaluateBindTransition(
  prevField,
  nextHand,
  currentBind,
  rules,
  isReversedBefore = false,
  isReversedAfter = false
) {
  const safeCurrent = currentBind
    ? {
        type: currentBind.type,
        suits: Array.isArray(currentBind.suits) ? currentBind.suits.slice() : [],
        expectedRank: Number.isInteger(currentBind.expectedRank)
          ? currentBind.expectedRank
          : null,
      }
    : createEmptyBindState();

  if (!prevField) return createEmptyBindState();

  // 単体ジョーカーは縛りを維持（スペ3返しや流れたときに解除）
  if (nextHand.isPureJoker) return safeCurrent;
  if (prevField.isPureJoker) return createEmptyBindState();

  const suitsMatch =
    hasDeterministicSuits(prevField) &&
    hasDeterministicSuits(nextHand) &&
    areSuitListsEqual(prevField.suits, nextHand.suits);

  const prevRank = getBindAnchorRank(prevField);
  const nextRank = getBindAnchorRank(nextHand);
  const stepBefore = isReversedBefore ? -1 : 1;
  const stepAfter = isReversedAfter ? -1 : 1;
  const isConsecutive =
    Number.isInteger(prevRank) &&
    Number.isInteger(nextRank) &&
    nextRank === prevRank + stepBefore;

  if (safeCurrent.type === BIND_TYPES.GEKI) {
    return {
      type: BIND_TYPES.GEKI,
      suits: safeCurrent.suits,
      expectedRank: Number.isInteger(nextRank) ? nextRank + stepAfter : null,
    };
  }

  if (rules.gekiBind && suitsMatch && isConsecutive) {
    return {
      type: BIND_TYPES.GEKI,
      suits: nextHand.suits.slice(),
      expectedRank: nextRank + stepAfter,
    };
  }

  if (rules.bind && suitsMatch) {
    return {
      type: BIND_TYPES.SUIT,
      suits: nextHand.suits.slice(),
      expectedRank: null,
    };
  }

  return createEmptyBindState();
}

function countResolvedRank(hand, targetRank) {
  if (!hand || !Array.isArray(hand.resolvedCards)) return 0;
  let count = 0;
  for (const entry of hand.resolvedCards) {
    if (entry.rankIndex === targetRank) count += 1;
  }
  return count;
}

/**
 * 提出された役によって発生する特殊効果を一括判定する。
 * ジョーカーが階段や複数枚で仮想ランクを担う場合は resolvedCards のランクを参照する。
 */
export function detectCardEffects(hand, isSpade3Return = false, rules = DEFAULT_RULES) {
  const triggersRevolution =
    Boolean(rules.revolution) &&
    ((hand.type === HAND_TYPES.GROUP && hand.count >= 4) ||
      (Boolean(rules.staircaseRevolution) &&
        hand.type === HAND_TYPES.STAIRCASE &&
        hand.count >= 4));

  const triggersEightCut = Boolean(rules.eightCut) && countResolvedRank(hand, RANK_8) > 0;
  const triggersElevenBack = Boolean(rules.elevenBack) && countResolvedRank(hand, RANK_J) > 0;
  const triggersSpade3Return = Boolean(rules.spade3Return) && Boolean(isSpade3Return);

  const fiveCount = countResolvedRank(hand, RANK_5);
  const fiveSkipCount =
    Boolean(rules.fiveSkip) && fiveCount > 0
      ? rules.fiveSkipStack
        ? fiveCount
        : 1
      : 0;

  const nineCount = countResolvedRank(hand, RANK_9);
  const nineReverseFlips =
    Boolean(rules.nineReverse) && nineCount > 0
      ? rules.nineReverseStack
        ? nineCount
        : 1
      : 0;
  const triggersNineReverse = nineReverseFlips % 2 === 1;

  const sevenPassCount = Boolean(rules.sevenPass) ? countResolvedRank(hand, RANK_7) : 0;
  const tenDiscardCount = Boolean(rules.tenDiscard) ? countResolvedRank(hand, RANK_10) : 0;

  return {
    triggersRevolution,
    triggersEightCut,
    triggersElevenBack,
    triggersSpade3Return,
    fiveSkipCount,
    nineReverseFlips,
    triggersNineReverse,
    sevenPassCount,
    tenDiscardCount,
  };
}

/**
 * 手札が0枚になった瞬間の反則上がり判定。
 * 最強札判定は「提出前の場の強さ順」（通常時は2、革命/11バック中は3）を基準に行う。
 */
export function checkFoulFinish(hand, effects, isReversedBefore = false, rules = DEFAULT_RULES) {
  const foul = rules?.foulFinish;
  if (!foul || !foul.enabled) {
    return { isFoul: false, reasons: [], labels: [] };
  }

  const reasons = [];
  const labels = [];

  if (foul.onJoker && hand.jokerCount > 0) {
    reasons.push('JOKER_FINISH');
    labels.push('ジョーカー上がり');
  }

  if (foul.onEight && effects.triggersEightCut) {
    reasons.push('EIGHT_FINISH');
    labels.push('8切り上がり');
  }

  if (foul.onSpade3 && effects.triggersSpade3Return) {
    reasons.push('SPADE3_FINISH');
    labels.push('スペ3返し上がり');
  }

  if (foul.onStrongest && !effects.triggersSpade3Return) {
    const strongestRank = isReversedBefore ? RANK_3 : RANK_2;
    const hasStrongest = countResolvedRank(hand, strongestRank) > 0;
    if (hasStrongest) {
      reasons.push(isReversedBefore ? 'STRONGEST_3_FINISH' : 'STRONGEST_2_FINISH');
      labels.push(isReversedBefore ? '革命時の最強札(3)上がり' : '最強札(2)上がり');
    }
  }

  return {
    isFoul: reasons.length > 0,
    reasons,
    labels,
  };
}

/**
 * 1位正常上がりが発生した瞬間の都落ち判定。
 * 条件を満たす場合、前ゲームの大富豪の座席番号を返す。
 */
export function checkMiyakoOchi(
  finishedSeat,
  prevClasses,
  winOrder,
  playerStatuses,
  rules = DEFAULT_RULES
) {
  if (!rules?.miyakoOchi) return null;
  if (!Array.isArray(prevClasses) || prevClasses.length === 0) return null;
  if (winOrder.length !== 1 || winOrder[0] !== finishedSeat) return null;

  const prevDaifugoSeat = prevClasses.findIndex((cls) => cls === PLAYER_CLASSES.DAIFUGO);
  if (prevDaifugoSeat === -1 || prevDaifugoSeat === finishedSeat) return null;
  if (playerStatuses[prevDaifugoSeat] !== 'ACTIVE') return null;

  return prevDaifugoSeat;
}

/**
 * 最終順位（1〜N）から次ゲームの階級配列を生成する。
 */
export function assignRoundClasses(finalRanks, playerCount = 4) {
  const order = CLASS_ORDER_BY_COUNT[playerCount] ?? CLASS_ORDER_BY_COUNT[4];
  return finalRanks.map((rank) => order[rank - 1] ?? PLAYER_CLASSES.HINMIN);
}

/**
 * ラウンド開始時の先手（親）座席を決定する。
 */
export function determineRoundStarter(hands, prevClasses, rules = DEFAULT_RULES, isFirstRound = true) {
  const session = rules?.session ?? DEFAULT_RULES.session;
  const findDiamond3Seat = () => {
    for (let s = 0; s < hands.length; s += 1) {
      if (hands[s].includes(DIAMOND_3_ID)) return s;
    }
    return 0;
  };

  if (isFirstRound) {
    return session.firstRoundStarter === 'SEAT_0' ? 0 : findDiamond3Seat();
  }

  if (session.subsequentRoundStarter === 'DAIHINMIN' && Array.isArray(prevClasses)) {
    const daihinminSeat = prevClasses.findIndex((cls) => cls === PLAYER_CLASSES.DAIHINMIN);
    if (daihinminSeat >= 0) return daihinminSeat;
  }

  return findDiamond3Seat();
}

/**
 * 2戦目以降のカード交換タスク一覧を作成する。
 * 下位階級（大貧民/貧民）の献上は AUTO_STRONGEST、上位階級（大富豪/富豪）の返却は CHOOSE。
 */
export function buildExchangeTasks(prevClasses, rules = DEFAULT_RULES, playerCount = 4) {
  const exchange = rules?.exchange;
  if (!exchange?.enabled || !Array.isArray(prevClasses) || prevClasses.length !== playerCount) {
    return [];
  }

  const tasks = [];
  const addPair = (upperClass, lowerClass, count, prefix) => {
    if (!Number.isInteger(count) || count <= 0) return;
    const upperSeat = prevClasses.indexOf(upperClass);
    const lowerSeat = prevClasses.indexOf(lowerClass);
    if (upperSeat === -1 || lowerSeat === -1 || upperSeat === lowerSeat) return;

    tasks.push({
      taskId: `${prefix}_give`,
      fromSeat: lowerSeat,
      toSeat: upperSeat,
      count,
      mode: 'AUTO_STRONGEST',
      completed: false,
      cards: [],
    });
    tasks.push({
      taskId: `${prefix}_return`,
      fromSeat: upperSeat,
      toSeat: lowerSeat,
      count,
      mode: 'CHOOSE',
      completed: false,
      cards: [],
    });
  };

  addPair(PLAYER_CLASSES.DAIFUGO, PLAYER_CLASSES.DAIHINMIN, exchange.daifugoToDaihinmin, 'daifugo');
  addPair(PLAYER_CLASSES.FUGO, PLAYER_CLASSES.HINMIN, exchange.fugoToHinmin, 'fugo');
  return tasks;
}

export function getEffectiveReversedFromFlags(rules, isRevolution, is11Back) {
  return isEffectiveReversed(rules, isRevolution, is11Back);
}
