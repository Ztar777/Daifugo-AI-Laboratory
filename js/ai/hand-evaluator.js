import {
  BIND_TYPES,
  HAND_TYPES,
  SPADE_3_ID,
  getRankIndex,
  getSuit,
  isJoker,
} from '../core/constants.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import { checkFoulFinish, detectCardEffects } from '../rules/rule-engine.js';
import {
  getCardStrength,
  getMinOpponentCount,
  getNextActiveSeat,
  getRankIndexByLabel,
  getRankStrength,
  getSuitsFromHandObj,
  isEffectivelyReversed,
  sortCardsByStrength,
} from './ai-move-gen.js';

const RANK_8 = getRankIndexByLabel('8');
const RANK_J = getRankIndexByLabel('J');

function extractBestStaircases(regulars) {
  const bySuit = [[], [], [], []];
  for (const cid of regulars) {
    bySuit[getSuit(cid)].push(cid);
  }
  const used = new Set();
  const staircases = [];
  for (let s = 0; s < 4; s += 1) {
    const sorted = bySuit[s]
      .map((id) => ({ id, pos: getRankStrength(getRankIndex(id), false) }))
      .sort((a, b) => a.pos - b.pos);
    let run = [];
    for (const item of sorted) {
      if (run.length === 0 || item.pos === run[run.length - 1].pos + 1) {
        run.push(item);
      } else {
        if (run.length >= 3) {
          staircases.push(run.map((x) => x.id));
          run.forEach((x) => used.add(x.id));
        }
        run = [item];
      }
    }
    if (run.length >= 3) {
      staircases.push(run.map((x) => x.id));
      run.forEach((x) => used.add(x.id));
    }
  }
  return { staircases, used };
}

function extractGroups(regulars) {
  const byRank = new Map();
  for (const cid of regulars) {
    const r = getRankIndex(cid);
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r).push(cid);
  }
  const groups = [];
  const singles = [];
  for (const list of byRank.values()) {
    if (list.length >= 2) groups.push(list);
    else singles.push(list[0]);
  }
  return { groups, singles };
}

/**
 * 手札を「階段優先」と「ペア優先」の両方で分割し、残手数が少ない方を採用する。
 */
export function analyzeHandStructure(hand, rules, isReversed = false) {
  if (!Array.isArray(hand) || hand.length === 0) {
    return {
      turns: 0,
      singlesCount: 0,
      weakSingles: 0,
      strongControls: 0,
      quadsCount: 0,
      avgStrength: 0,
      hasEight: false,
      hasSpade3: false,
      hasJoker: false,
      weakRatio: 0,
    };
  }

  const jokers = hand.filter((c) => isJoker(c));
  const regulars = hand.filter((c) => !isJoker(c));

  // Strategy A: ペア優先
  const gA = extractGroups(regulars);
  const sA = rules?.staircase ? extractBestStaircases(gA.singles) : { staircases: [], used: new Set() };
  const remSinglesA = gA.singles.filter((id) => !sA.used.has(id));
  const turnsA = gA.groups.length + sA.staircases.length + Math.max(0, remSinglesA.length - (jokers.length > 0 ? 1 : 0)) + (jokers.length > 0 && remSinglesA.length === 0 ? 1 : 0);

  // Strategy B: 階段優先
  const sB = rules?.staircase ? extractBestStaircases(regulars) : { staircases: [], used: new Set() };
  const remB = regulars.filter((id) => !sB.used.has(id));
  const gB = extractGroups(remB);
  const turnsB = gB.groups.length + sB.staircases.length + Math.max(0, gB.singles.length - (jokers.length > 0 ? 1 : 0)) + (jokers.length > 0 && gB.singles.length === 0 ? 1 : 0);

  const chosenGroups = turnsB < turnsA ? gB.groups : gA.groups;
  const chosenSingles = turnsB < turnsA ? gB.singles : remSinglesA;
  const rawTurns = Math.min(turnsA, turnsB);

  let sumStr = 0;
  let weakCount = 0;
  let strongControls = jokers.length;
  let hasEight = false;

  for (const cid of regulars) {
    const r = getRankIndex(cid);
    const str = getRankStrength(r, isReversed);
    sumStr += str;
    if (str <= 4) weakCount += 1;
    if (str >= 11) strongControls += 1;
    if (r === RANK_8 && rules?.eightCut) {
      hasEight = true;
      strongControls += 0.65;
    }
  }

  let weakSingles = 0;
  for (const cid of chosenSingles) {
    if (getRankStrength(getRankIndex(cid), isReversed) <= 4) weakSingles += 1;
  }

  const quadsCount = chosenGroups.filter((g) => g.length >= 4 || (rules?.revolution && g.length === 3 && jokers.length > 0)).length;
  const avgStrength = regulars.length > 0 ? sumStr / regulars.length : 12;

  return {
    turns: rawTurns,
    singlesCount: chosenSingles.length,
    weakSingles,
    strongControls,
    quadsCount,
    avgStrength,
    hasEight,
    hasSpade3: hand.includes(SPADE_3_ID),
    hasJoker: jokers.length > 0,
    weakRatio: regulars.length > 0 ? weakCount / regulars.length : 0,
  };
}

export function evaluateHandValue(hand, rules, isReversed = false) {
  if (!hand || hand.length === 0) return 10000;
  const st = analyzeHandStructure(hand, rules, isReversed);
  let score = 0;
  score -= st.turns * 145;
  score -= hand.length * 14;
  score -= st.weakSingles * 36;
  score += st.avgStrength * 16;
  score += st.strongControls * 42;
  if (st.hasJoker) score += 130;
  if (st.hasSpade3 && rules?.spade3Return) score += 28;
  if (st.quadsCount > 0 && rules?.revolution) score += 85 * st.quadsCount;
  return score;
}

export function removeCardsFromHand(hand, cardsToRemove) {
  const counts = new Map();
  for (const c of cardsToRemove) counts.set(c, (counts.get(c) ?? 0) + 1);
  const next = [];
  for (const c of hand) {
    const rem = counts.get(c) ?? 0;
    if (rem > 0) counts.set(c, rem - 1);
    else next.push(c);
  }
  return next;
}

function getPlayAverageStrength(move, isReversed, rules) {
  const regulars = move.cards.filter((c) => !isJoker(c));
  if (regulars.length === 0) return getCardStrength(move.cards[0], isReversed, rules);
  let sum = 0;
  for (const c of regulars) sum += getRankStrength(getRankIndex(c), isReversed);
  return sum / regulars.length;
}

/**
 * 1手の評価スコア（Normalは基本値、Hard以上は全14ルールと終盤緊急度まで考慮）。
 */
export function evaluatePlayHeuristic(move, obs, mySeat, options = {}) {
  const tactical = options.tactical !== false;
  const rules = obs.rules;
  const isReversed = isEffectivelyReversed(obs);
  const hand = obs.myHand;
  const remaining = removeCardsFromHand(hand, move.cards);
  const effects = detectCardEffects(move.hand, move.isSpade3Return, rules);
  const nextReversed = effects.triggersRevolution
    ? !isReversed
    : effects.triggersElevenBack
      ? !isReversed
      : isReversed;

  // 上がり手判定（反則上がりを徹底的に回避）
  if (remaining.length === 0) {
    const foul = checkFoulFinish(move.hand, effects, isReversed, rules);
    if (foul.isFoul) return -20000;
    return 25000;
  }

  const before = analyzeHandStructure(hand, rules, isReversed);
  const after = analyzeHandStructure(remaining, rules, nextReversed);
  const minOpp = getMinOpponentCount(obs.playerMeta, mySeat);
  const isEndgameDanger = minOpp <= 2;
  const isMidLate = minOpp <= 4;
  const playAvg = getPlayAverageStrength(move, isReversed, rules);

  let score = 0;
  // 残手数を減らす・枚数を減らす
  score += (before.turns - after.turns) * 165;
  score += move.cards.length * 22;
  // 基本は弱いカードから処理し、強いカードを温存
  score -= playAvg * (obs.field ? 9 : 13);

  // ジョーカー温存（単体で序盤に無駄撃ちしない）
  if (move.hand?.isPureJoker && !isEndgameDanger) {
    score -= obs.field ? 125 : 220;
  } else if (move.cards.some((c) => isJoker(c)) && !effects.triggersRevolution && !isEndgameDanger) {
    score -= 95;
  }

  // 反則上がりになりやすい札だけ最後に残すリスクを軽減
  if (remaining.length === 1 && rules?.foulFinish?.enabled) {
    const remCard = remaining[0];
    if (isJoker(remCard) && rules.foulFinish.onJoker) score -= 220;
    const remRank = getRankIndex(remCard);
    if (remRank === RANK_8 && rules.foulFinish.onEight) score -= 180;
    if (remCard === SPADE_3_ID && rules.foulFinish.onSpade3) score -= 90;
    if (!isJoker(remCard) && getRankStrength(remRank, nextReversed) === 12 && rules.foulFinish.onStrongest) {
      score -= 170;
    }
  }

  if (!tactical) return score;

  // 8切り
  if (effects.triggersEightCut) {
    if (after.turns <= 2) score += 160;
    else if (isEndgameDanger) score += 190;
    else if (!obs.field && before.weakSingles <= 1) score -= 45;
    else score += 55;
  }

  // スペ3返し
  if (effects.triggersSpade3Return) {
    score += isEndgameDanger ? 260 : 190;
  } else if (move.cards.includes(SPADE_3_ID) && rules?.spade3Return && rules?.joker?.count > 0) {
    // 場が通常でまだ序盤ならスペ3を温存
    if (obs.field !== null && !isEndgameDanger) score -= 42;
    else if (!obs.field && minOpp >= 6) score -= 22;
  }

  // 革命（弱札が多いときほど超有利、強札だらけなら封印）
  if (effects.triggersRevolution) {
    const revEval = evaluateHandValue(remaining, rules, !isReversed);
    const keepEval = evaluateHandValue(remaining, rules, isReversed);
    score += (revEval - keepEval) * 0.65;
    if (after.avgStrength >= 6.5) score += 80;
    else score -= 120;
  }

  // 11バック（弱札の連打に使う）
  if (effects.triggersElevenBack) {
    const backEval = evaluateHandValue(remaining, rules, !isReversed);
    const keepEval = evaluateHandValue(remaining, rules, isReversed);
    score += (backEval - keepEval) * 0.25;
  }

  // 5飛び・9リバース（次席が上がり間近なら大ボーナス）
  const statuses = obs.playerMeta.map((p) => p?.status ?? PLAYER_STATUS.ACTIVE);
  const nextSeat = getNextActiveSeat(statuses, mySeat, obs.direction ?? 1, 1);
  if (effects.fiveSkipCount > 0 && nextSeat >= 0 && obs.playerMeta[nextSeat]?.handCount <= 2) {
    score += 130;
  }
  if (effects.triggersNineReverse && nextSeat >= 0 && obs.playerMeta[nextSeat]?.handCount <= 2) {
    score += 95;
  }

  // 7渡し・10捨て（余っている弱い単体札があるほど価値が高い）
  if (effects.sevenPassCount > 0) {
    score += after.weakSingles > 0 ? 55 * Math.min(effects.sevenPassCount, after.weakSingles) : -25;
  }
  if (effects.tenDiscardCount > 0) {
    score += after.weakSingles > 0 ? 60 * Math.min(effects.tenDiscardCount, after.weakSingles) : -20;
  }

  // 縛り形成（自分が同じマークを複数持っていたら優位に立てる）
  if (obs.field && rules?.bind && obs.bindState?.type === BIND_TYPES.NONE) {
    const fieldSuits = getSuitsFromHandObj(obs.field);
    const moveSuits = getSuitsFromHandObj(move.hand);
    if (fieldSuits.length > 0 && fieldSuits.length === moveSuits.length && fieldSuits.every((s, i) => s === moveSuits[i])) {
      const remSameSuit = remaining.filter((c) => !isJoker(c) && moveSuits.includes(getSuit(c))).length;
      score += remSameSuit >= 2 ? 42 : -12;
    }
  }

  // 終盤：相手が残り2枚以下なら強いカードでも止めにいく
  if (isEndgameDanger && obs.field) {
    score += 75 + playAvg * 4;
  } else if (!isMidLate && obs.field && playAvg >= 11 && after.turns >= 3) {
    // 序盤で2/Aを不用意に吐き出さない
    score -= 68;
  }

  // 階段が崩れてないか・ペアが崩れていないかの微調整（Jなど単体で切るとき）
  if (move.hand?.type === HAND_TYPES.SINGLE && move.cards[0] !== SPADE_3_ID) {
    const r = getRankIndex(move.cards[0]);
    const sameRankRem = remaining.filter((c) => !isJoker(c) && getRankIndex(c) === r).length;
    if (sameRankRem === 1) score -= 28; // ペア崩し抑制
    if (sameRankRem >= 2) score -= 55;  // スリーカード/革命候補崩し抑制
    if (r === RANK_J && rules?.elevenBack && !effects.triggersElevenBack) score -= 8;
  }

  return score;
}

export function evaluatePassHeuristic(obs, mySeat) {
  if (!obs.field) return -99999;
  const minOpp = getMinOpponentCount(obs.playerMeta, mySeat);
  // 相手が残り1〜2枚ならパスは非常に危険
  if (minOpp <= 1) return -260;
  if (minOpp <= 2) return -140;
  if (obs.field.owner === mySeat) return -60;
  return 18;
}

function chooseSubsetToKeepMaxHand(hand, removeCount, obs, forbidProtect = true) {
  const k = Math.max(0, Math.min(removeCount, hand.length));
  if (k === 0) return [];
  if (k === hand.length) return hand.slice();

  const rules = obs.rules;
  const isReversed = isEffectivelyReversed(obs);

  const scoreRemoval = (chosen) => {
    const rem = removeCardsFromHand(hand, chosen);
    let score = evaluateHandValue(rem, rules, isReversed);
    if (forbidProtect) {
      for (const c of chosen) {
        if (isJoker(c)) score -= 500;
        else {
          const str = getRankStrength(getRankIndex(c), isReversed);
          if (str === 12) score -= 220;
          if (str === 11) score -= 110;
          if (c === SPADE_3_ID && rules?.spade3Return && rules?.joker?.count > 0) score -= 90;
        }
      }
    }
    return score;
  };

  if (k <= 2 && hand.length <= 15) {
    let best = null;
    let bestScore = -Infinity;
    if (k === 1) {
      for (let i = 0; i < hand.length; i += 1) {
        const cand = [hand[i]];
        const s = scoreRemoval(cand);
        if (s > bestScore) {
          bestScore = s;
          best = cand;
        }
      }
    } else {
      for (let i = 0; i < hand.length; i += 1) {
        for (let j = i + 1; j < hand.length; j += 1) {
          const cand = [hand[i], hand[j]];
          const s = scoreRemoval(cand);
          if (s > bestScore) {
            bestScore = s;
            best = cand;
          }
        }
      }
    }
    if (best) return best;
  }

  // 3枚以上は弱いカードから貪欲に選択
  let pool = hand.slice();
  const picked = [];
  while (picked.length < k && pool.length > 0) {
    let bestCard = pool[0];
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      const c = pool[i];
      const s = evaluateHandValue(removeCardsFromHand(pool, [c]), rules, isReversed) - (isJoker(c) ? 500 : 0);
      if (s > bestScore) {
        bestScore = s;
        bestCard = c;
      }
    }
    picked.push(bestCard);
    pool = removeCardsFromHand(pool, [bestCard]);
  }
  return picked.length === k ? picked : sortCardsByStrength(hand, isReversed, rules).slice(0, k);
}

export function chooseExchangeCards(hand, count, obs) {
  return chooseSubsetToKeepMaxHand(hand, count, obs, true);
}

export function chooseSevenPassCards(hand, count, obs) {
  return chooseSubsetToKeepMaxHand(hand, count, obs, true);
}

export function chooseTenDiscardCards(hand, count, obs) {
  return chooseSubsetToKeepMaxHand(hand, count, obs, true);
}
