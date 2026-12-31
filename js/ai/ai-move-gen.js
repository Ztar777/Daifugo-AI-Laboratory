import {
  BIND_TYPES,
  HAND_TYPES,
  JOKER_ID,
  RANK_LABELS,
  SPADE_3_ID,
  getRankIndex,
  getSuit,
  isJoker,
  isValidCardId,
  makeCardId,
} from '../core/constants.js';
import { validatePlay } from '../core/hand-validator.js';

export const NORMAL_RANK_ORDER = Object.freeze([
  '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2',
]);

const RANK_STRENGTH_MAP = new Map();
const LABEL_TO_RANK_IDX = new Map();
NORMAL_RANK_ORDER.forEach((label, pos) => {
  const idx = RANK_LABELS.indexOf(label);
  if (idx >= 0) {
    RANK_STRENGTH_MAP.set(idx, pos);
    LABEL_TO_RANK_IDX.set(label, idx);
  }
});

export function getRankIndexByLabel(label) {
  return LABEL_TO_RANK_IDX.has(label) ? LABEL_TO_RANK_IDX.get(label) : -1;
}

export function getRankStrength(rankIndex, isReversed = false) {
  const base = RANK_STRENGTH_MAP.has(rankIndex) ? RANK_STRENGTH_MAP.get(rankIndex) : 0;
  return isReversed ? 12 - base : base;
}

export function isEffectivelyReversed(obs) {
  if (!obs) return false;
  if (typeof obs.isReversed === 'boolean') return obs.isReversed;
  return Boolean(obs.isRevolution) !== Boolean(obs.is11Back);
}

export function getCardStrength(cardId, isReversed = false, rules = null) {
  if (isJoker(cardId)) {
    const jokerBeatsAll = rules?.joker?.jokerBeatsAllInRevolution !== false;
    return jokerBeatsAll || !isReversed ? 100 : -1;
  }
  return getRankStrength(getRankIndex(cardId), isReversed);
}

export function sortCardsByStrength(cards, isReversed = false, rules = null) {
  return cards.slice().sort((a, b) => {
    const sa = getCardStrength(a, isReversed, rules);
    const sb = getCardStrength(b, isReversed, rules);
    if (sa !== sb) return sa - sb;
    if (isJoker(a)) return 1;
    if (isJoker(b)) return -1;
    return getSuit(a) - getSuit(b);
  });
}

export function getActorSeatFromObs(obs) {
  if (!obs) return -1;
  if (Number.isInteger(obs.mySeat)) return obs.mySeat;
  if (Number.isInteger(obs.seat)) return obs.seat;
  if (Number.isInteger(obs.exchangeInfo?.myRequiredTask?.fromSeat)) {
    return obs.exchangeInfo.myRequiredTask.fromSeat;
  }
  if (Number.isInteger(obs.pendingAction?.seat)) return obs.pendingAction.seat;
  return Number.isInteger(obs.turnSeat) ? obs.turnSeat : -1;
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
  if (jCount > 0 && isJoker(JOKER_ID)) {
    for (let i = 0; i < jCount; i += 1) deck.push(JOKER_ID);
  }
  return deck;
}

/**
 * 公開情報（obs）だけから既知カードを回収する。
 * 非公開情報には一切アクセスしない。
 */
export function collectKnownPublicCards(obs) {
  const seen = new Set();
  const pushList = (list) => {
    if (!Array.isArray(list)) return;
    for (const c of list) {
      if (typeof c === 'number' && (isValidCardId(c) || isJoker(c))) {
        seen.add(c);
      }
    }
  };
  pushList(obs?.myHand);
  pushList(obs?.field?.cards);
  pushList(obs?.discardPile);
  pushList(obs?.discardedCards);
  pushList(obs?.seenCards);
  if (Array.isArray(obs?.publicEvents)) {
    for (const ev of obs.publicEvents) {
      if (ev && Array.isArray(ev.cards)) pushList(ev.cards);
    }
  }
  if (Array.isArray(obs?.publicHistory)) {
    for (const entry of obs.publicHistory) {
      if (entry && Array.isArray(entry.cards)) pushList(entry.cards);
    }
  }
  return seen;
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
    if (statuses[seat] === 'ACTIVE') moved += 1;
  }
  return statuses[seat] === 'ACTIVE' ? seat : -1;
}

export function getMinOpponentCount(playerMeta, mySeat) {
  let min = 99;
  for (let s = 0; s < playerMeta.length; s += 1) {
    if (s === mySeat) continue;
    const meta = playerMeta[s];
    if (meta && meta.status === 'ACTIVE' && meta.handCount > 0 && meta.handCount < min) {
      min = meta.handCount;
    }
  }
  return min;
}

export function getSuitsFromHandObj(handObj) {
  if (!handObj) return [];
  if (Array.isArray(handObj.resolvedCards) && handObj.resolvedCards.length > 0) {
    return Array.from(
      new Set(
        handObj.resolvedCards
          .map((c) => c.suit)
          .filter((s) => Number.isInteger(s))
      )
    ).sort((a, b) => a - b);
  }
  if (Number.isInteger(handObj.suit)) return [handObj.suit];
  if (Array.isArray(handObj.cards)) {
    return Array.from(
      new Set(
        handObj.cards
          .filter((c) => !isJoker(c))
          .map((c) => getSuit(c))
      )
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

export function computeNextBindState(prevField, nextHand, prevBindState, rules, isReversed = false) {
  const emptyBind = { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
  if (!prevField || !nextHand) return emptyBind;
  if (nextHand.isPureJoker || prevField.isPureJoker) {
    return prevBindState ?? emptyBind;
  }
  if (!rules?.bind && !rules?.gekiBind) return emptyBind;

  const prevSuits = getSuitsFromHandObj(prevField);
  const nextSuits = getSuitsFromHandObj(nextHand);
  if (!sameSuits(prevSuits, nextSuits)) {
    return prevBindState ?? emptyBind;
  }

  if (rules.gekiBind) {
    const prevBase = Number.isInteger(prevField.baseRank) ? prevField.baseRank : -1;
    const nextBase = Number.isInteger(nextHand.baseRank) ? nextHand.baseRank : -1;
    const ps = getRankStrength(prevBase, isReversed);
    const ns = getRankStrength(nextBase, isReversed);
    if (prevBase >= 0 && nextBase >= 0 && ns - ps === 1) {
      const targetStr = ns + 1;
      const expectedLabel = NORMAL_RANK_ORDER[isReversed ? 12 - targetStr : targetStr];
      const expectedRank = expectedLabel ? getRankIndexByLabel(expectedLabel) : null;
      return {
        type: BIND_TYPES.GEKI,
        suits: nextSuits,
        expectedRank: expectedRank >= 0 ? expectedRank : null,
      };
    }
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

function generateCombos(items, k, limit = 6) {
  const out = [];
  if (k <= 0 || k > items.length) return out;
  const buf = [];
  function dfs(start) {
    if (out.length >= limit) return;
    if (buf.length === k) {
      out.push(buf.slice());
      return;
    }
    const need = k - buf.length;
    for (let i = start; i <= items.length - need; i += 1) {
      buf.push(items[i]);
      dfs(i + 1);
      buf.pop();
      if (out.length >= limit) return;
    }
  }
  dfs(0);
  return out;
}

function addValidatedCandidate(results, seenKeys, chosen, hand, field, bindState, rules, ctx) {
  const res = validatePlay(chosen, hand, field, bindState, rules, ctx);
  if (!res || !res.ok) return;
  const sortedKey = chosen.slice().sort((a, b) => a - b).join(',');

  if (Array.isArray(res.interpretations) && res.interpretations.length > 1) {
    for (const interp of res.interpretations) {
      const key = `${sortedKey}|${interp.startRank ?? 'n'}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      results.push({
        cards: chosen.slice(),
        hand: interp,
        preferredStartRank: interp.startRank ?? null,
        isSpade3Return: Boolean(res.isSpade3Return),
      });
    }
    return;
  }

  const startRank = res.hand?.startRank ?? null;
  const key = `${sortedKey}|${startRank ?? 'n'}`;
  if (seenKeys.has(key)) return;
  seenKeys.add(key);
  results.push({
    cards: chosen.slice(),
    hand: res.hand,
    preferredStartRank: startRank,
    isSpade3Return: Boolean(res.isSpade3Return),
  });
}

function collectStaircaseCandidates(suitCards, jokers, rules, exactLen, maxLen, allowJoker) {
  const candidates = [];
  const sorted = suitCards
    .map((id) => ({ id, pos: getRankStrength(getRankIndex(id), false) }))
    .sort((a, b) => a.pos - b.pos);

  if (sorted.length === 0) return candidates;
  const byPos = new Map();
  for (const item of sorted) {
    if (!byPos.has(item.pos)) byPos.set(item.pos, item.id);
  }
  const hasJ = allowJoker && jokers.length > 0 && rules?.joker?.allowInStaircase !== false;
  const jokerId = hasJ ? jokers[0] : null;
  const startLen = exactLen ?? 3;
  const endLen = exactLen ?? Math.min(maxLen, 5);

  for (let len = startLen; len <= endLen; len += 1) {
    for (let sPos = 0; sPos <= 13 - len; sPos += 1) {
      const realCards = [];
      let missing = 0;
      for (let off = 0; off < len; off += 1) {
        const cid = byPos.get(sPos + off);
        if (cid !== undefined) realCards.push(cid);
        else missing += 1;
      }
      if (missing === 0) {
        candidates.push(realCards);
      } else if (missing === 1 && hasJ && realCards.length >= 2) {
        candidates.push([...realCards, jokerId]);
      }
    }
  }
  return candidates;
}

/**
 * 現在の手札から出せる合法手一覧をすべて生成し、validatePlay で厳密検証する。
 */
export function generateLegalPlays(hand, field, bindState, rules, ctx = {}, options = {}) {
  if (!Array.isArray(hand) || hand.length === 0) return [];
  const fastMode = Boolean(options.fastMode);
  const comboLimit = fastMode ? 2 : 6;

  const results = [];
  const seenKeys = new Set();
  const jokers = hand.filter((c) => isJoker(c));
  const regulars = hand.filter((c) => !isJoker(c));

  const byRank = new Map();
  const bySuit = [[], [], [], []];
  for (const cid of regulars) {
    const r = getRankIndex(cid);
    const s = getSuit(cid);
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r).push(cid);
    if (s >= 0 && s < 4) bySuit[s].push(cid);
  }

  // 1) 自由手番（場が空）
  if (!field) {
    for (const cid of regulars) {
      addValidatedCandidate(results, seenKeys, [cid], hand, field, bindState, rules, ctx);
    }
    if (jokers.length > 0 && rules?.joker?.allowAsSingle !== false) {
      addValidatedCandidate(results, seenKeys, [jokers[0]], hand, field, bindState, rules, ctx);
    }

    for (const group of byRank.values()) {
      for (let k = 2; k <= Math.min(4, group.length); k += 1) {
        const combos = generateCombos(group, k, k === group.length ? 1 : comboLimit);
        for (const c of combos) {
          addValidatedCandidate(results, seenKeys, c, hand, field, bindState, rules, ctx);
        }
      }
      if (jokers.length > 0 && rules?.joker?.allowInPair !== false) {
        for (let k = 1; k <= Math.min(3, group.length); k += 1) {
          const combos = generateCombos(group, k, fastMode ? 1 : 3);
          for (const c of combos) {
            addValidatedCandidate(results, seenKeys, [...c, jokers[0]], hand, field, bindState, rules, ctx);
          }
        }
      }
    }

    if (rules?.staircase) {
      const maxLen = fastMode ? 4 : Math.min(5, hand.length);
      for (let s = 0; s < 4; s += 1) {
        const stList = collectStaircaseCandidates(bySuit[s], jokers, rules, null, maxLen, true);
        for (const st of stList) {
          addValidatedCandidate(results, seenKeys, st, hand, field, bindState, rules, ctx);
        }
      }
    }
    return results;
  }

  // 2) ジョーカー単体への返し（スペ3返しのみ）
  if (field.isPureJoker) {
    if (rules?.spade3Return && hand.includes(SPADE_3_ID)) {
      addValidatedCandidate(results, seenKeys, [SPADE_3_ID], hand, field, bindState, rules, ctx);
    }
    return results;
  }

  // 3) 単体フォロー
  if (field.type === HAND_TYPES.SINGLE) {
    for (const cid of regulars) {
      addValidatedCandidate(results, seenKeys, [cid], hand, field, bindState, rules, ctx);
    }
    if (jokers.length > 0 && rules?.joker?.allowAsSingle !== false) {
      addValidatedCandidate(results, seenKeys, [jokers[0]], hand, field, bindState, rules, ctx);
    }
    return results;
  }

  // 4) ペア・複数枚フォロー
  if (field.type === HAND_TYPES.GROUP) {
    const need = field.count;
    for (const group of byRank.values()) {
      if (group.length >= need) {
        const combos = generateCombos(group, need, fastMode && !bindState?.suits?.length ? 1 : comboLimit);
        for (const c of combos) {
          addValidatedCandidate(results, seenKeys, c, hand, field, bindState, rules, ctx);
        }
      }
      if (jokers.length > 0 && rules?.joker?.allowInPair !== false && group.length >= need - 1 && need >= 2) {
        const combos = generateCombos(group, need - 1, fastMode ? 1 : 3);
        for (const c of combos) {
          addValidatedCandidate(results, seenKeys, [...c, jokers[0]], hand, field, bindState, rules, ctx);
        }
      }
    }
    return results;
  }

  // 5) 階段フォロー
  if (field.type === HAND_TYPES.STAIRCASE && rules?.staircase) {
    const need = field.count;
    for (let s = 0; s < 4; s += 1) {
      const stList = collectStaircaseCandidates(bySuit[s], jokers, rules, need, need, true);
      for (const st of stList) {
        addValidatedCandidate(results, seenKeys, st, hand, field, bindState, rules, ctx);
      }
    }
  }

  return results;
}
