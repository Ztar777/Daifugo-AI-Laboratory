import {
  BIND_TYPES,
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
import { isCardFoulRisk, isLiveSpade3 } from './hand-analyzer.js';
import {
  getCardStrengthValue,
  getMinOpponentCount,
  getNextActiveSeat,
  getSuitsFromPlay,
  isEffectivelyReversed,
  isPlayBoss,
  sortCardsByStrength,
} from './ai-move-gen.js';

function extractBestStaircases(regulars) {
  const bySuit = [[], [], [], []];
  for (const cid of regulars) bySuit[getSuit(cid)].push(cid);

  const used = new Set();
  const staircases = [];
  for (let s = 0; s < 4; s += 1) {
    const sorted = bySuit[s]
      .map((id) => ({ id, pos: getEffectiveStrength(getRankIndex(id), false) }))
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

/**
 * ペア優先分割と階段優先分割の両方を比較し、残手数が小さい構造を採る。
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
      rankCounts: new Array(13).fill(0),
    };
  }

  const jokers = hand.filter((c) => isJoker(c));
  const regulars = hand.filter((c) => !isJoker(c));
  const rankCounts = new Array(13).fill(0);
  for (const cid of regulars) {
    const r = getRankIndex(cid);
    if (r >= 0 && r < 13) rankCounts[r] += 1;
  }

  // A: ペア優先
  const gA = extractGroups(regulars);
  const sA = rules?.staircase ? extractBestStaircases(gA.singles) : { staircases: [], used: new Set() };
  const remSinglesA = gA.singles.filter((id) => !sA.used.has(id));
  const jCount = jokers.length;
  const turnsA =
    gA.groups.length +
    sA.staircases.length +
    Math.max(0, remSinglesA.length - jCount) +
    (jCount > 0 && remSinglesA.length === 0 ? 1 : 0);

  // B: 階段優先
  const sB = rules?.staircase ? extractBestStaircases(regulars) : { staircases: [], used: new Set() };
  const remB = regulars.filter((id) => !sB.used.has(id));
  const gB = extractGroups(remB);
  const turnsB =
    gB.groups.length +
    sB.staircases.length +
    Math.max(0, gB.singles.length - jCount) +
    (jCount > 0 && gB.singles.length === 0 ? 1 : 0);

  const chosenGroups = turnsB < turnsA ? gB.groups : gA.groups;
  const chosenSingles = turnsB < turnsA ? gB.singles : remSinglesA;
  const rawTurns = Math.min(turnsA, turnsB);

  let sumStr = 0;
  let strongControls = jCount;
  let hasEight = false;
  for (const cid of regulars) {
    const r = getRankIndex(cid);
    const eff = getEffectiveStrength(r, isReversed);
    sumStr += eff;
    if (eff >= 11) strongControls += 1;
    if (r === RANK_8 && rules?.eightCut) {
      hasEight = true;
      strongControls += 0.65;
    }
  }

  let weakSingles = 0;
  for (const cid of chosenSingles) {
    if (getEffectiveStrength(getRankIndex(cid), isReversed) <= 4) weakSingles += 1;
  }

  const quadsCount = chosenGroups.filter(
    (g) => g.length >= 4 || (rules?.revolution && g.length === 3 && jCount > 0)
  ).length;

  return {
    turns: rawTurns,
    singlesCount: chosenSingles.length,
    weakSingles,
    strongControls,
    quadsCount,
    avgStrength: regulars.length > 0 ? sumStr / regulars.length : 12,
    hasEight,
    hasSpade3: hand.includes(SPADE_3_ID),
    hasJoker: jCount > 0,
    rankCounts,
  };
}

export function evaluateHandValue(hand, rules, isReversed = false) {
  if (!hand || hand.length === 0) return 10000;
  const st = analyzeHandStructure(hand, rules, isReversed);
  let score = 0;
  score -= st.turns * 150;
  score -= hand.length * 14;
  score -= st.weakSingles * 38;
  score += st.avgStrength * 16;
  score += st.strongControls * 42;
  if (st.hasJoker) score += 135;
  if (st.hasSpade3 && rules?.spade3Return) score += 26;
  if (st.quadsCount > 0 && rules?.revolution) score += 88 * st.quadsCount;
  return score;
}

/**
 * 1手の評価（tier: 'normal' / 'advanced' / 'hard'）。
 */
export function evaluatePlayHeuristic(play, obs, mySeat, options = {}) {
  const tier = options.tier ?? 'hard';
  const unseenStats = options.unseenStats ?? null;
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

  // 上がり手判定（反則上がり回避を最優先）
  if (remaining.length === 0) {
    const foul = checkFoulFinish(play, effects, isReversed, rules);
    return foul.isFoul ? -20000 : 25000;
  }

  const before = analyzeHandStructure(hand, rules, isReversed);
  const after = analyzeHandStructure(remaining, rules, nextReversed);
  const minOpp = getMinOpponentCount(obs.playerMeta, mySeat);
  const isEndgameDanger = minOpp <= 2;
  const isMidLate = minOpp <= 4;
  const playStrength = Number.isFinite(play.strength)
    ? Math.min(14, play.strength)
    : getCardStrengthValue(play.cards[0], isReversed, rules);

  let score = 0;
  score += (before.turns - after.turns) * 165;
  score += play.cards.length * 22;
  score -= playStrength * (obs.field ? 9 : 13);

  // ジョーカー温存
  if (play.isPureJoker && !isEndgameDanger && after.turns > 1) {
    score -= obs.field ? 125 : 220;
  } else if (play.usesJokerAsWild && !effects.triggersRevolution && !isEndgameDanger && hand.length > 4) {
    score -= 92;
  }

  // 残り1枚で反則上がりになりやすい札だけ残す形を回避
  if (remaining.length === 1) {
    if (isCardFoulRisk(remaining[0], nextReversed, rules)) {
      score -= 210;
    } else {
      score += 48;
    }
  }

  if (tier === 'normal') return score;

  const liveSpade3 = isLiveSpade3(rules, obs.discardPile ?? [], obs.field);

  // 8切り
  if (effects.triggersEightCut) {
    if (after.turns <= 2) score += 165;
    else if (isEndgameDanger) score += 195;
    else if (!obs.field && before.weakSingles <= 1) score -= 42;
    else score += 58;
  }

  // スペ3返し・生きている♠3温存
  if (effects.triggersSpade3Return) {
    score += isEndgameDanger ? 265 : 195;
  } else if (play.type === HAND_TYPES.SINGLE && play.isSpade3 && liveSpade3) {
    const jokerStillOut = unseenStats ? unseenStats.jokerCount > 0 : (rules?.joker?.count ?? 1) > 0;
    if (jokerStillOut && !isEndgameDanger) score -= obs.field ? 48 : 26;
  }

  // 革命損得計算
  if (effects.triggersRevolution) {
    const revEval = evaluateHandValue(remaining, rules, !isReversed);
    const keepEval = evaluateHandValue(remaining, rules, isReversed);
    score += (revEval - keepEval) * 0.65;
    score += after.avgStrength >= 6.5 ? 75 : -115;
  }

  // 11バック
  if (effects.triggersElevenBack) {
    const backEval = evaluateHandValue(remaining, rules, !isReversed);
    const keepEval = evaluateHandValue(remaining, rules, isReversed);
    score += (backEval - keepEval) * 0.25;
  }

  // 5飛び・9リバース（次席がリーチなら高評価）
  const statuses = obs.playerMeta.map((p) => p?.status ?? PLAYER_STATUS.ACTIVE);
  const nextSeat = getNextActiveSeat(statuses, mySeat, obs.direction ?? 1, 1);
  if (effects.fiveSkipCount > 0 && nextSeat >= 0 && obs.playerMeta[nextSeat]?.handCount <= 2) {
    score += 135;
  }
  if (effects.triggersNineReverse && nextSeat >= 0 && obs.playerMeta[nextSeat]?.handCount <= 2) {
    score += 100;
  }

  // 7渡し・10捨て
  if (effects.sevenPassCount > 0) {
    score += after.weakSingles > 0 ? 58 * Math.min(effects.sevenPassCount, after.weakSingles) : -24;
  }
  if (effects.tenDiscardCount > 0) {
    score += after.weakSingles > 0 ? 64 * Math.min(effects.tenDiscardCount, after.weakSingles) : -20;
  }

  // 縛り誘導
  if (obs.field && rules?.bind && obs.bindState?.type === BIND_TYPES.NONE) {
    const fieldSuits = getSuitsFromPlay(obs.field);
    const moveSuits = getSuitsFromPlay(play);
    if (fieldSuits.length > 0 && fieldSuits.length === moveSuits.length && fieldSuits.every((s, i) => s === moveSuits[i])) {
      const remSameSuit = remaining.filter((c) => !isJoker(c) && moveSuits.includes(getSuit(c))).length;
      score += remSameSuit >= 2 ? 46 : -14;
    }
  }

  // ペア・トリプル崩し抑制
  if (play.type === HAND_TYPES.SINGLE && !play.isPureJoker && play.cards[0] !== SPADE_3_ID) {
    const r = getRankIndex(play.cards[0]);
    if (before.rankCounts[r] === 2) score -= 28;
    else if (before.rankCounts[r] >= 3) score -= 56;
    if (r === RANK_J && rules?.elevenBack && !effects.triggersElevenBack) score -= 8;
  }

  // 終盤緊急度／序盤の強札温存
  if (isEndgameDanger && obs.field) {
    score += 78 + playStrength * 4;
  } else if (!isMidLate && obs.field && playStrength >= 11 && after.turns >= 3) {
    score -= 68;
  }

  // Hard以上：未出札カウントを使ったボス札評価
  if (tier === 'hard' && unseenStats) {
    const boss = isPlayBoss(play, unseenStats, obs);
    if (boss) {
      if (after.turns <= 1 && !isCardFoulRisk(remaining[0], nextReversed, rules)) {
        // 確実に流して次で上がれる勝ち筋
        score += 240;
      } else if (isEndgameDanger && obs.field) {
        score += 120;
      } else if (!obs.field && after.turns >= 2) {
        // まだ残手数があるのに確定ボス札を先に吐くのを少し抑制
        score -= 48;
      }
    }
    // ジョーカーが既に場外に出ているなら安心加点（高札の信頼度アップ）
    if (unseenStats.jokerCount === 0 && !obs.field && playStrength >= 11 && after.turns <= 2) {
      score += 40;
    }
  }

  return score;
}

export function evaluatePassHeuristic(obs, mySeat) {
  if (!obs.field) return -99999;
  const minOpp = getMinOpponentCount(obs.playerMeta, mySeat);
  if (minOpp <= 1) return -280;
  if (minOpp <= 2) return -145;
  if (obs.field.owner === mySeat) return -65;
  return 18;
}

export function chooseRemovalCards(hand, removeCount, obs, forbidProtect = true) {
  const k = Math.max(0, Math.min(removeCount, hand.length));
  if (k === 0) return [];
  if (k === hand.length) return hand.slice();

  const rules = obs.rules;
  const isReversed = isEffectivelyReversed(obs);
  const liveSpade3 = isLiveSpade3(rules, obs.discardPile ?? [], obs.field);

  const scoreRemoval = (chosen) => {
    const rem = removeCardsFromHand(hand, chosen);
    let score = evaluateHandValue(rem, rules, isReversed);
    if (forbidProtect) {
      for (const c of chosen) {
        if (isJoker(c)) score -= 500;
        else {
          const r = getRankIndex(c);
          const eff = getEffectiveStrength(r, isReversed);
          if (eff === 12) score -= 220;
          if (eff === 11) score -= 115;
          if (r === RANK_8 && rules?.eightCut) score -= 75;
          if (c === SPADE_3_ID && liveSpade3) score -= 95;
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

  let pool = hand.slice();
  const picked = [];
  while (picked.length < k && pool.length > 0) {
    let bestCard = pool[0];
    let bestScore = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      const c = pool[i];
      const s = scoreRemoval([c]);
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
