import {
  BIND_TYPES,
  HAND_TYPES,
  JOKER_ID,
  JOKER_SINGLE_STRENGTH,
  SPADE_3_ID,
  getEffectiveStrength,
  getRankIndex,
  getSuit,
  isJoker,
  isValidCardId,
  makeCardId,
} from '../core/constants.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import { enumerateLegalPlays } from '../core/hand-validator.js';

export function isEffectivelyReversed(obs) {
  if (!obs) return false;
  if (typeof obs.isReversed === 'boolean') return obs.isReversed;
  return Boolean(obs.isRevolution) !== Boolean(obs.is11Back);
}

export function getActorSeatFromObs(obs) {
  if (!obs) return -1;
  if (Number.isInteger(obs.viewerSeat)) return obs.viewerSeat;
  if (Number.isInteger(obs.exchangeInfo?.myRequiredTask?.fromSeat)) {
    return obs.exchangeInfo.myRequiredTask.fromSeat;
  }
  if (Number.isInteger(obs.pendingAction?.seat)) return obs.pendingAction.seat;
  return Number.isInteger(obs.turnSeat) ? obs.turnSeat : -1;
}

export function getCardStrengthValue(cardId, isReversed = false, rules = null) {
  if (isJoker(cardId)) {
    const jokerBeatsAll = rules?.joker?.jokerBeatsAllInRevolution !== false;
    return jokerBeatsAll || !isReversed ? JOKER_SINGLE_STRENGTH : -1;
  }
  return getEffectiveStrength(getRankIndex(cardId), isReversed);
}

export function sortCardsByStrength(cards, isReversed = false, rules = null) {
  return cards.slice().sort((a, b) => {
    const sa = getCardStrengthValue(a, isReversed, rules);
    const sb = getCardStrengthValue(b, isReversed, rules);
    if (sa !== sb) return sa - sb;
    if (isJoker(a)) return 1;
    if (isJoker(b)) return -1;
    return getSuit(a) - getSuit(b);
  });
}

export function getRankFromStrength(strength, isReversed = false) {
  if (strength < 0 || strength > 12) return null;
  for (let r = 0; r < 13; r += 1) {
    if (getEffectiveStrength(r, isReversed) === strength) return r;
  }
  return null;
}

export function buildDeckIds(jokerCount = 1) {
  const deck = [];
  for (let suit = 0; suit < 4; suit += 1) {
    for (let r = 0; r < 13; r += 1) {
      const id = makeCardId(suit, r);
      if (isValidCardId(id)) deck.push(id);
    }
  }
  const jCount = Math.max(0, Math.min(2, jokerCount | 0));
  for (let i = 0; i < jCount; i += 1) deck.push(JOKER_ID);
  return deck;
}

/**
 * 公開情報（自分の手札・現在の場・捨て札・公開プレイ履歴）だけから
 * 相手が持っている可能性がある未出カード一覧を返す。
 * 非公開情報には一切触れない。
 */
export function collectUnseenCards(obs) {
  const jokerCount = Math.max(0, obs?.rules?.joker?.count ?? 1);
  const deck = buildDeckIds(jokerCount);
  const knownRegular = new Set();
  let knownJokerCount = 0;

  const exclusiveSources = [obs?.myHand, obs?.field?.cards, obs?.discardPile];
  for (const list of exclusiveSources) {
    if (!Array.isArray(list)) continue;
    for (const c of list) {
      if (isJoker(c)) knownJokerCount += 1;
      else if (typeof c === 'number' && isValidCardId(c)) knownRegular.add(c);
    }
  }

  // playedHistory の通常カードも重複安全に補完（場上書き前の札漏れ対策）
  if (Array.isArray(obs?.playedHistory)) {
    for (const entry of obs.playedHistory) {
      if (!entry || !Array.isArray(entry.cards)) continue;
      for (const c of entry.cards) {
        if (!isJoker(c) && typeof c === 'number' && isValidCardId(c)) {
          knownRegular.add(c);
        } else if (jokerCount === 1 && isJoker(c)) {
          knownJokerCount = Math.max(knownJokerCount, 1);
        }
      }
    }
  }

  let jokersToExclude = Math.min(jokerCount, knownJokerCount);
  const unseen = [];
  for (const cid of deck) {
    if (isJoker(cid)) {
      if (jokersToExclude > 0) jokersToExclude -= 1;
      else unseen.push(cid);
    } else if (!knownRegular.has(cid)) {
      unseen.push(cid);
    }
  }
  return unseen;
}

export function buildUnseenStats(obs) {
  const isReversed = isEffectivelyReversed(obs);
  const unseen = collectUnseenCards(obs);
  const rankCounts = new Array(13).fill(0);
  const suitCounts = [0, 0, 0, 0];
  let jokerCount = 0;
  let hasUnseenSpade3 = false;
  let maxSingleStrength = -1;

  for (const cid of unseen) {
    if (isJoker(cid)) {
      jokerCount += 1;
      continue;
    }
    const r = getRankIndex(cid);
    const s = getSuit(cid);
    if (r >= 0 && r < 13) {
      rankCounts[r] += 1;
      const eff = getEffectiveStrength(r, isReversed);
      if (eff > maxSingleStrength) maxSingleStrength = eff;
    }
    if (s >= 0 && s < 4) suitCounts[s] += 1;
    if (cid === SPADE_3_ID) hasUnseenSpade3 = true;
  }

  return {
    unseenCards: unseen,
    totalUnseen: unseen.length,
    rankCounts,
    suitCounts,
    jokerCount,
    hasUnseenSpade3,
    maxSingleStrength,
  };
}

/**
 * 相手が公開情報上、返し札を持てない（確定で場を取れる）か保守的に判定する。
 */
export function isPlayBoss(play, unseenStats, obs) {
  if (!play || !unseenStats) return false;
  const rules = obs?.rules;
  const isReversed = isEffectivelyReversed(obs);

  if (play.isPureJoker) {
    const canSpade3Kill = Boolean(rules?.spade3Return && unseenStats.hasUnseenSpade3);
    return !canSpade3Kill;
  }

  const jokerCanBeatSingle =
    unseenStats.jokerCount > 0 &&
    rules?.joker?.allowAsSingle !== false &&
    (!isReversed || rules?.joker?.jokerBeatsAllInRevolution !== false);

  if (play.type === HAND_TYPES.SINGLE) {
    if (jokerCanBeatSingle) return false;
    return play.strength >= unseenStats.maxSingleStrength;
  }

  if (play.type === HAND_TYPES.GROUP) {
    const wildJoker =
      rules?.joker?.allowInPair !== false ? unseenStats.jokerCount : 0;
    for (let r = 0; r < 13; r += 1) {
      const eff = getEffectiveStrength(r, isReversed);
      if (eff > play.strength && unseenStats.rankCounts[r] + wildJoker >= play.count) {
        return false;
      }
    }
    return true;
  }

  return false;
}

/**
 * 公開パス履歴から、各席の「高ランク札・ジョーカーを持たない傾向」を軽く推定する。
 * 温存パスの可能性があるため 0 にはせずソフトな重みとして使う。
 */
export function estimateOpponentPassProfile(obs) {
  const weights = [1, 1, 1, 1];
  const passCounts = [0, 0, 0, 0];
  const highFieldPasses = [0, 0, 0, 0];
  if (!Array.isArray(obs?.passHistory)) {
    return { highCardWeights: weights, passCounts, highFieldPasses };
  }
  for (const entry of obs.passHistory) {
    if (!entry || !Number.isInteger(entry.seat)) continue;
    const s = entry.seat;
    if (s < 0 || s > 3) continue;
    passCounts[s] += 1;
    const fs = Number.isFinite(entry.fieldStrength)
      ? entry.fieldStrength
      : Number.isFinite(entry.strength)
        ? entry.strength
        : -1;
    if (fs >= 8) {
      highFieldPasses[s] += 1;
      weights[s] = Math.max(0.45, weights[s] * 0.8);
    } else {
      weights[s] = Math.max(0.65, weights[s] * 0.94);
    }
  }
  return { highCardWeights: weights, passCounts, highFieldPasses };
}

export function getNextActiveSeat(statuses, fromSeat, direction = 1, steps = 1) {
  const n = statuses.length;
  if (n === 0 || fromSeat < 0) return -1;
  let seat = fromSeat;
  let moved = 0;
  let guard = 0;
  const maxGuard = n * Math.max(1, steps) + n;
  while (moved < steps && guard < maxGuard) {
    seat = (seat + direction + n) % n;
    guard += 1;
    if (statuses[seat] === PLAYER_STATUS.ACTIVE) moved += 1;
  }
  return statuses[seat] === PLAYER_STATUS.ACTIVE ? seat : -1;
}

export function getMinOpponentCount(playerMeta, mySeat) {
  let min = 99;
  for (let s = 0; s < playerMeta.length; s += 1) {
    if (s === mySeat) continue;
    const meta = playerMeta[s];
    if (meta && meta.status === PLAYER_STATUS.ACTIVE && meta.handCount > 0 && meta.handCount < min) {
      min = meta.handCount;
    }
  }
  return min;
}

export function getSuitsFromPlay(play) {
  if (!play) return [];
  if (Array.isArray(play.suits) && play.suits.length > 0) {
    return Array.from(new Set(play.suits.filter((s) => Number.isInteger(s)))).sort((a, b) => a - b);
  }
  if (Number.isInteger(play.suit)) return [play.suit];
  if (Array.isArray(play.resolvedCards) && play.resolvedCards.length > 0) {
    return Array.from(
      new Set(play.resolvedCards.map((c) => c.suit).filter((s) => Number.isInteger(s)))
    ).sort((a, b) => a - b);
  }
  return [];
}

function sameSuits(a, b) {
  if (a.length === 0 || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function computeNextBindState(prevField, nextPlay, prevBindState, rules, isReversed = false) {
  const emptyBind = { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
  if (!prevField || !nextPlay) return emptyBind;
  if (nextPlay.isPureJoker || prevField.isPureJoker) {
    return prevBindState ?? emptyBind;
  }
  if (!rules?.bind && !rules?.gekiBind) return emptyBind;

  const prevSuits = getSuitsFromPlay(prevField);
  const nextSuits = getSuitsFromPlay(nextPlay);
  if (!sameSuits(prevSuits, nextSuits)) {
    return prevBindState ?? emptyBind;
  }

  if (
    rules.gekiBind &&
    Number.isFinite(prevField.strength) &&
    Number.isFinite(nextPlay.strength) &&
    nextPlay.strength - prevField.strength === 1
  ) {
    const expectedRank = getRankFromStrength(nextPlay.strength + 1, isReversed);
    return {
      type: BIND_TYPES.GEKI,
      suits: nextSuits,
      expectedRank,
    };
  }

  if (rules.bind) {
    return {
      type: BIND_TYPES.SUIT,
      suits: nextSuits,
      expectedRank: null,
    };
  }

  return prevBindState ?? emptyBind;
}

/**
 * 公式 hand-validator.js の enumerateLegalPlays をそのまま利用し、
 * ルール整合性100%の合法手一覧を返す。
 */
export function generateLegalPlays(hand, field, bindState, rules, ctx = {}) {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  return enumerateLegalPlays(hand, field, bindState, rules, {
    isRevolution: Boolean(ctx.isRevolution),
    is11Back: Boolean(ctx.is11Back),
  });
}
