import {
  GAME_PHASES,
  HAND_TYPES,
  JOKER_SINGLE_STRENGTH,
  PENDING_TYPES,
  getEffectiveStrength,
  getRankIndex,
  isJoker,
} from '../core/constants.js';
import { enumerateLegalPlays } from '../core/hand-validator.js';
import { checkFoulFinish, detectCardEffects } from '../rules/rule-engine.js';
import {
  analyzeHand,
  isCardFoulRisk,
  isLiveSpade3,
  selectCardsByKeepValue,
} from './hand-analyzer.js';

const HAND_TYPE_ORDER = Object.freeze({
  [HAND_TYPES.SINGLE]: 0,
  [HAND_TYPES.GROUP]: 1,
  [HAND_TYPES.STAIRCASE]: 2,
});

function getMinOpponentHandCount(observation) {
  let min = Infinity;
  for (const p of observation.playerMeta) {
    if (p.seat === observation.viewerSeat) continue;
    if (p.status !== 'ACTIVE') continue;
    if (p.handCount < min) min = p.handCount;
  }
  return Number.isFinite(min) ? min : 13;
}

function getRemainingAfterPlay(hand, playedCards) {
  const used = new Set(playedCards);
  return hand.filter((c) => !used.has(c));
}

function sortWeakestRaw(cards, isReversed) {
  return cards.slice().sort((a, b) => {
    const sa = isJoker(a) ? JOKER_SINGLE_STRENGTH : getEffectiveStrength(getRankIndex(a), isReversed);
    const sb = isJoker(b) ? JOKER_SINGLE_STRENGTH : getEffectiveStrength(getRankIndex(b), isReversed);
    if (sa !== sb) return sa - sb;
    return a - b;
  });
}

function toPlayAction(seat, play) {
  const action = {
    type: 'PLAY',
    seat,
    cards: play.cards.slice(),
  };
  if (play.type === HAND_TYPES.STAIRCASE && Number.isInteger(play.startRank)) {
    action.preferredStartRank = play.startRank;
  }
  return action;
}

function evaluateFoulForFinishingPlay(play, observation) {
  if (play.cards.length !== observation.myHand.length) return false;
  const effects = detectCardEffects(play, play.isSpade3Return, observation.rules);
  const foul = checkFoulFinish(play, effects, observation.isReversed, observation.rules);
  return foul.isFoul;
}

/**
 * Lv1: Beginner
 * ペア温存・反則回避・相手残枚数分析を一切せず、
 * 「最も弱い合法手（単体優先）」を選ぶ素直な初心者AI。
 */
export function chooseBeginnerAction(observation) {
  const seat = observation.viewerSeat;

  if (observation.phase === GAME_PHASES.EXCHANGING) {
    const task = observation.exchangeInfo?.myRequiredTask;
    if (!task) return null;
    const weakest = sortWeakestRaw(observation.myHand, false).slice(0, task.count);
    return { type: 'EXCHANGE', seat, cards: weakest };
  }

  if (observation.phase === GAME_PHASES.WAITING_PENDING) {
    const pending = observation.pendingAction;
    if (!pending || !pending.canAct) return null;
    const weakest = sortWeakestRaw(observation.myHand, observation.isReversed).slice(
      0,
      pending.requiredCount
    );
    return { type: pending.type, seat, cards: weakest };
  }

  if (observation.phase !== GAME_PHASES.PLAYING || observation.turnSeat !== seat) {
    return null;
  }

  const legalPlays = enumerateLegalPlays(
    observation.myHand,
    observation.field,
    observation.bindState,
    observation.rules,
    { isRevolution: observation.isRevolution, is11Back: observation.is11Back }
  );

  if (legalPlays.length === 0) {
    return { type: 'PASS', seat };
  }

  // 単体優先・弱さ優先・枚数少なめ（ペアも構わず崩す）
  legalPlays.sort((a, b) => {
    const ta = HAND_TYPE_ORDER[a.type] ?? 9;
    const tb = HAND_TYPE_ORDER[b.type] ?? 9;
    if (ta !== tb) return ta - tb;
    if (a.strength !== b.strength) return a.strength - b.strength;
    if (a.count !== b.count) return a.count - b.count;
    return a.cards[0] - b.cards[0];
  });

  return toPlayAction(seat, legalPlays[0]);
}

function scoreEasyPlay(play, observation, analysis, minOpponentHand, isLeading) {
  const { rules, isReversed, myHand, discardPile, field } = observation;
  const effects = detectCardEffects(play, play.isSpade3Return, rules);
  const remaining = getRemainingAfterPlay(myHand, play.cards);
  const liveSpade3 = isLiveSpade3(rules, discardPile, field);

  // リード時はペア・階段などの複数枚を優先し、フォロー時はパス(0点)との比較で選ぶ
  let score = isLeading
    ? 40 + 32 * (play.count - 1) - 2.1 * play.strength
    : 30 - 2.3 * play.strength + 10 * (play.count - 1);

  if (play.type === HAND_TYPES.STAIRCASE && isLeading) {
    score += 12;
  }

  // 革命判断（手札が弱めなら革命で有利に、強めなら避ける）
  if (effects.triggersRevolution) {
    const wantsFlip = isReversed ? analysis.avgStrength >= 6.5 : analysis.avgStrength <= 5.5;
    score += wantsFlip ? 45 : -35;
  }

  // 8切り：終盤やリード奪取に有効。序盤に余裕があるならやや温存
  if (effects.triggersEightCut) {
    if (isLeading) {
      score += minOpponentHand <= 3 ? 6 : -14;
    } else {
      score += minOpponentHand <= 3 || myHand.length <= 5 ? 24 : 8;
    }
  }

  // スペ3返しはほぼ常に強い
  if (effects.triggersSpade3Return) {
    score += 48;
  }

  // ジョーカー単体温存（終盤や相手の上がり阻止時のみ解禁）
  if (play.isPureJoker) {
    if (minOpponentHand <= 2 || myHand.length <= 3) {
      score += 16;
    } else {
      score -= isLeading ? 85 : 68;
    }
  }

  // ジョーカーをワイルド補完に使うのも基本は温存寄り
  if (play.usesJokerAsWild && myHand.length > 4 && minOpponentHand > 2) {
    score -= 42;
  }

  // 生きている♠3を通常の単体で無駄打ちしない
  if (play.type === HAND_TYPES.SINGLE && play.isSpade3 && !effects.triggersSpade3Return && liveSpade3) {
    score -= minOpponentHand <= 2 ? 5 : 44;
  }

  // 強札（A/2 または革命時の4/3）の序盤温存
  if (!play.isPureJoker && play.strength >= 11 && myHand.length > 4 && minOpponentHand > 3) {
    score -= isLeading ? 30 : 26;
  }

  // 自然ペア・トリプルを単体で崩すのを避ける
  if (play.type === HAND_TYPES.SINGLE && !play.isPureJoker) {
    const rank = getRankIndex(play.cards[0]);
    if (analysis.rankCounts[rank] >= 2 && myHand.length > 3) {
      score -= analysis.rankCounts[rank] >= 3 ? 30 : 22;
    }
    if (rules.staircase && analysis.staircaseCardSet.has(play.cards[0]) && myHand.length > 3) {
      score -= 18;
    }
  }

  // 残り1枚だけ「反則札」が残る詰み形を避ける
  if (remaining.length === 1) {
    if (isCardFoulRisk(remaining[0], isReversed, rules)) {
      score -= 58;
    } else {
      score += 24;
    }
  }

  // 相手が残り1〜2枚で上がりそうなときは積極的に止めにいく
  if (!isLeading && minOpponentHand <= 2) {
    score += 32;
  }

  return score;
}

/**
 * Lv2: Easy
 * 手札のペア・階段保護、ジョーカー/8/強札/♠3の温存、反則上がり回避、
 * 相手残り1〜2枚時の阻止行動、不要札での交換・7渡し・10捨てを行う。
 */
export function chooseEasyAction(observation) {
  const seat = observation.viewerSeat;
  const analysis = analyzeHand(
    observation.myHand,
    observation.isReversed,
    observation.rules,
    observation.discardPile,
    observation.field
  );

  if (observation.phase === GAME_PHASES.EXCHANGING) {
    const task = observation.exchangeInfo?.myRequiredTask;
    if (!task) return null;
    const cards = selectCardsByKeepValue(
      observation.myHand,
      task.count,
      observation,
      analysis,
      'EXCHANGE'
    );
    return { type: 'EXCHANGE', seat, cards };
  }

  if (observation.phase === GAME_PHASES.WAITING_PENDING) {
    const pending = observation.pendingAction;
    if (!pending || !pending.canAct) return null;
    const mode = pending.type === PENDING_TYPES.TEN_DISCARD ? 'TEN_DISCARD' : 'SEVEN_PASS';
    const cards = selectCardsByKeepValue(
      observation.myHand,
      pending.requiredCount,
      observation,
      analysis,
      mode
    );
    return { type: pending.type, seat, cards };
  }

  if (observation.phase !== GAME_PHASES.PLAYING || observation.turnSeat !== seat) {
    return null;
  }

  const legalPlays = enumerateLegalPlays(
    observation.myHand,
    observation.field,
    observation.bindState,
    observation.rules,
    { isRevolution: observation.isRevolution, is11Back: observation.is11Back }
  );

  if (legalPlays.length === 0) {
    return { type: 'PASS', seat };
  }

  const nonFoulPlays = [];
  const foulPlays = [];
  for (const play of legalPlays) {
    if (evaluateFoulForFinishingPlay(play, observation)) foulPlays.push(play);
    else nonFoulPlays.push(play);
  }

  // 非反則で即座に上がれる手があれば最優先で選ぶ
  const instantWins = nonFoulPlays.filter((p) => p.cards.length === observation.myHand.length);
  if (instantWins.length > 0) {
    instantWins.sort((a, b) => a.strength - b.strength || a.cards[0] - b.cards[0]);
    return toPlayAction(seat, instantWins[0]);
  }

  const isLeading = observation.field === null;
  if (nonFoulPlays.length === 0) {
    // フォロー中に反則上がりしか残っていなければパスで回避
    if (!isLeading) return { type: 'PASS', seat };
    return toPlayAction(seat, foulPlays[0]);
  }

  const minOpponentHand = getMinOpponentHandCount(observation);
  let bestPlay = nonFoulPlays[0];
  let bestScore = -Infinity;

  for (const play of nonFoulPlays) {
    const score = scoreEasyPlay(play, observation, analysis, minOpponentHand, isLeading);
    if (
      score > bestScore ||
      (score === bestScore && play.strength < bestPlay.strength) ||
      (score === bestScore && play.strength === bestPlay.strength && play.cards[0] < bestPlay.cards[0])
    ) {
      bestScore = score;
      bestPlay = play;
    }
  }

  // フォロー時はパス（基準0点）より良ければ提出、温存が勝ればパス
  if (!isLeading && bestScore < 0) {
    return { type: 'PASS', seat };
  }

  return toPlayAction(seat, bestPlay);
}
