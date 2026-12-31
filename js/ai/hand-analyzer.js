import {
  CARDS_PER_SUIT,
  JOKER_ID,
  RANK_2,
  RANK_3,
  RANK_8,
  SUIT_COUNT,
  getEffectiveStrength,
  getRankIndex,
  getSuit,
  isJoker,
  isSpade3,
} from '../core/constants.js';

export function countCardsByRank(hand) {
  const rankCounts = new Array(CARDS_PER_SUIT).fill(0);
  let jokerCount = 0;
  for (const cardId of hand) {
    if (isJoker(cardId)) jokerCount += 1;
    else rankCounts[getRankIndex(cardId)] += 1;
  }
  return { rankCounts, jokerCount };
}

export function isLiveSpade3(rules, discardPile = [], field = null) {
  if (!rules?.spade3Return) return false;
  if (field?.isPureJoker) return true;
  // 既に捨て札に流れて場にも出ていないならジョーカー返し機会はない
  return !discardPile.includes(JOKER_ID);
}

export function isStrongestRank(rankIndex, isReversed) {
  return rankIndex === (isReversed ? RANK_3 : RANK_2);
}

export function isControlCard(cardId, isReversed, rules = {}, discardPile = [], field = null) {
  if (isJoker(cardId)) return true;
  const rank = getRankIndex(cardId);
  if (rules.eightCut && rank === RANK_8) return true;
  if (isSpade3(cardId) && isLiveSpade3(rules, discardPile, field)) return true;
  if (isStrongestRank(rank, isReversed)) return true;
  return false;
}

export function isCardFoulRisk(cardId, isReversed, rules = {}) {
  const foul = rules?.foulFinish;
  if (!foul?.enabled) return false;
  if (isJoker(cardId)) return Boolean(foul.onJoker);
  const rank = getRankIndex(cardId);
  if (foul.onEight && rules.eightCut && rank === RANK_8) return true;
  if (foul.onStrongest && isStrongestRank(rank, isReversed)) return true;
  return false;
}

/**
 * 同スート3枚以上の自然階段（ジョーカーなし）に含まれるカード集合を抽出する。
 */
export function findNaturalStaircaseCards(hand) {
  const bySuit = Array.from({ length: SUIT_COUNT }, () => []);
  for (const cardId of hand) {
    if (!isJoker(cardId)) bySuit[getSuit(cardId)].push(cardId);
  }
  const runs = [];
  const staircaseCardSet = new Set();

  for (let s = 0; s < SUIT_COUNT; s += 1) {
    const cards = bySuit[s].slice().sort((a, b) => getRankIndex(a) - getRankIndex(b));
    if (cards.length < 3) continue;
    let run = [cards[0]];
    for (let i = 1; i < cards.length; i += 1) {
      if (getRankIndex(cards[i]) === getRankIndex(cards[i - 1]) + 1) {
        run.push(cards[i]);
      } else {
        if (run.length >= 3) {
          runs.push(run);
          for (const c of run) staircaseCardSet.add(c);
        }
        run = [cards[i]];
      }
    }
    if (run.length >= 3) {
      runs.push(run);
      for (const c of run) staircaseCardSet.add(c);
    }
  }

  return { runs, staircaseCardSet };
}

/**
 * 公開情報と自手札だけで手札構造を分析し、最小上がり手数の目安を算出する。
 */
export function analyzeHand(hand, isReversed = false, rules = {}, discardPile = [], field = null) {
  const groupsByRank = Array.from({ length: CARDS_PER_SUIT }, () => []);
  let jokerCount = 0;
  let strengthSum = 0;
  let nonJokerCount = 0;

  for (const cardId of hand) {
    if (isJoker(cardId)) {
      jokerCount += 1;
    } else {
      const rank = getRankIndex(cardId);
      groupsByRank[rank].push(cardId);
      strengthSum += getEffectiveStrength(rank, isReversed);
      nonJokerCount += 1;
    }
  }

  const rankCounts = groupsByRank.map((g) => g.length);
  const { runs, staircaseCardSet } = rules.staircase
    ? findNaturalStaircaseCards(hand)
    : { runs: [], staircaseCardSet: new Set() };

  const singletons = [];
  const controlCards = [];
  let strongCount = 0;
  let hasRevolutionPotential = false;
  let distinctRankTurns = 0;

  for (let r = 0; r < CARDS_PER_SUIT; r += 1) {
    const cnt = rankCounts[r];
    if (cnt === 0) continue;
    distinctRankTurns += 1;
    if (rules.revolution && (cnt >= 4 || (cnt >= 3 && jokerCount >= 1))) {
      hasRevolutionPotential = true;
    }
    if (cnt === 1 && !staircaseCardSet.has(groupsByRank[r][0])) {
      singletons.push(groupsByRank[r][0]);
    }
  }

  if (rules.staircase && rules.staircaseRevolution) {
    for (const run of runs) {
      if (run.length >= 4 || (run.length >= 3 && jokerCount >= 1)) {
        hasRevolutionPotential = true;
      }
    }
  }

  for (const cardId of hand) {
    if (isControlCard(cardId, isReversed, rules, discardPile, field)) {
      controlCards.push(cardId);
    }
    if (isJoker(cardId)) {
      strongCount += 1;
    } else if (getEffectiveStrength(getRankIndex(cardId), isReversed) >= 10) {
      strongCount += 1;
    }
  }

  // 自然階段による手数短縮を控えめに反映した推定最小手数
  let savedTurns = 0;
  for (const run of runs) {
    let singleInRun = 0;
    for (const c of run) {
      if (rankCounts[getRankIndex(c)] === 1) singleInRun += 1;
    }
    if (singleInRun >= 3) savedTurns += singleInRun - 1;
  }

  const baseTurns = Math.max(0, distinctRankTurns - savedTurns);
  const estimatedTurns = hand.length === 0
    ? 0
    : Math.max(1, baseTurns + (jokerCount > 0 && singletons.length === 0 ? 1 : 0));

  return {
    totalCards: hand.length,
    nonJokerCount,
    jokerCount,
    rankCounts,
    groupsByRank,
    staircaseRuns: runs,
    staircaseCardSet,
    singletons,
    controlCards,
    strongCount,
    avgStrength: nonJokerCount > 0 ? strengthSum / nonJokerCount : 13,
    hasRevolutionPotential,
    estimatedTurns,
  };
}

/**
 * カードを手札に残す価値（高いほど温存・捨てたくない）。
 * Lv2 Easy のカード交換・7渡し・10捨て判断で共有する。
 */
export function scoreCardKeepValue(cardId, observation, analysis, contextMode = 'GENERAL') {
  const { rules, isReversed, discardPile, field, myHand } = observation;

  if (isJoker(cardId)) {
    // 10捨てで終盤ジョーカー上がり反則しか残らない場合は処分価値が上がる
    if (
      contextMode === 'TEN_DISCARD' &&
      myHand.length <= 3 &&
      rules?.foulFinish?.enabled &&
      rules.foulFinish.onJoker
    ) {
      return -10;
    }
    return 100;
  }

  const rank = getRankIndex(cardId);
  const strength = getEffectiveStrength(rank, isReversed);
  let value = strength * 2.2;

  const groupSize = analysis.rankCounts[rank];
  if (groupSize >= 4 && rules.revolution) value += 26;
  else if (groupSize === 3) value += 16;
  else if (groupSize === 2) value += 9;

  if (rules.staircase && analysis.staircaseCardSet.has(cardId)) {
    value += 11;
  }

  if (rules.eightCut && rank === RANK_8) {
    value += contextMode === 'TEN_DISCARD' && myHand.length <= 2 && rules?.foulFinish?.onEight
      ? -6
      : 18;
  }

  if (isSpade3(cardId) && isLiveSpade3(rules, discardPile, field)) {
    value += field?.isPureJoker ? 60 : 30;
  }

  if (isStrongestRank(rank, isReversed)) {
    value += contextMode === 'TEN_DISCARD' && myHand.length <= 2 && rules?.foulFinish?.onStrongest
      ? -4
      : 14;
  }

  return value;
}

/**
 * 指定枚数の不要札を選ぶ（keepValueの低い順）。
 */
export function selectCardsByKeepValue(hand, count, observation, analysis, contextMode = 'GENERAL') {
  const take = Math.min(Math.max(0, count), hand.length);
  if (take === 0) return [];
  const scored = hand.map((cardId) => ({
    cardId,
    value: scoreCardKeepValue(cardId, observation, analysis, contextMode),
  }));
  scored.sort((a, b) => (a.value !== b.value ? a.value - b.value : a.cardId - b.cardId));
  return scored.slice(0, take).map((item) => item.cardId);
}
