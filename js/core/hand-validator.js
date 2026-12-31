import {
  BIND_TYPES,
  CARDS_PER_SUIT,
  ERROR_CODES,
  HAND_TYPES,
  JOKER_SINGLE_STRENGTH,
  SUIT_COUNT,
  getEffectiveStrength,
  getRankIndex,
  getSuit,
  isEffectiveReversed,
  isJoker,
  isSpade3,
  isValidCardId,
} from './constants.js';

function getJokerRules(rules) {
  const j = rules?.joker ?? {};
  return {
    allowAsSingle: j.allowAsSingle !== false,
    allowInPair: j.allowInPair !== false,
    allowInStaircase: j.allowInStaircase !== false,
    jokerBeatsAllInRevolution: j.jokerBeatsAllInRevolution !== false,
    ignoresBind: j.ignoresBind !== false,
  };
}

function uniqueSortedNumbers(values) {
  return Array.from(new Set(values)).sort((a, b) => a - b);
}

function sortCardsCanonical(cards) {
  return cards.slice().sort((a, b) => {
    const aj = isJoker(a);
    const bj = isJoker(b);
    if (aj && bj) return 0;
    if (aj) return 1;
    if (bj) return -1;
    const ra = getRankIndex(a);
    const rb = getRankIndex(b);
    if (ra !== rb) return ra - rb;
    return getSuit(a) - getSuit(b);
  });
}

function hasDuplicateCards(cards) {
  const seen = new Set();
  for (const c of cards) {
    if (seen.has(c)) return true;
    seen.add(c);
  }
  return false;
}

export function isHandInInventory(selectedCards, hand) {
  const available = new Set(hand);
  for (const c of selectedCards) {
    if (!available.has(c)) return false;
  }
  return true;
}

export function computeHandStrength(analyzed, isReversed, rules) {
  const jokerRules = getJokerRules(rules);
  if (analyzed.isPureJoker) {
    if (isReversed && !jokerRules.jokerBeatsAllInRevolution) {
      return -1;
    }
    return JOKER_SINGLE_STRENGTH;
  }
  if (analyzed.type === HAND_TYPES.SINGLE || analyzed.type === HAND_TYPES.GROUP) {
    return getEffectiveStrength(analyzed.baseRank, isReversed);
  }
  if (analyzed.type === HAND_TYPES.STAIRCASE) {
    // 通常時は開始ランクが高いほど強く、反転時は終了ランクが低いほど強い
    return isReversed ? (CARDS_PER_SUIT - 1 - analyzed.endRank) : analyzed.startRank;
  }
  throw new Error(`Unknown hand type: ${analyzed.type}`);
}

function buildSingleAnalysis(cardId, isReversed, rules) {
  const jokerRules = getJokerRules(rules);
  if (isJoker(cardId)) {
    if (!jokerRules.allowAsSingle) {
      return { ok: false, code: ERROR_CODES.JOKER_NOT_ALLOWED, message: 'ジョーカー単体出しは無効です。' };
    }
    const base = {
      type: HAND_TYPES.SINGLE,
      count: 1,
      cards: [cardId],
      resolvedCards: [{ cardId, isJoker: true, rankIndex: null, suit: null }],
      isPureJoker: true,
      isSpade3: false,
      jokerCount: 1,
      baseRank: null,
      startRank: null,
      endRank: null,
      suit: null,
      suits: [],
      lowRank: null,
      highRank: null,
      usesJokerAsWild: false,
    };
    return {
      ok: true,
      interpretations: [{ ...base, strength: computeHandStrength(base, isReversed, rules) }],
    };
  }

  const rankIndex = getRankIndex(cardId);
  const suit = getSuit(cardId);
  const base = {
    type: HAND_TYPES.SINGLE,
    count: 1,
    cards: [cardId],
    resolvedCards: [{ cardId, isJoker: false, rankIndex, suit }],
    isPureJoker: false,
    isSpade3: isSpade3(cardId),
    jokerCount: 0,
    baseRank: rankIndex,
    startRank: null,
    endRank: null,
    suit,
    suits: [suit],
    lowRank: rankIndex,
    highRank: rankIndex,
    usesJokerAsWild: false,
  };
  return {
    ok: true,
    interpretations: [{ ...base, strength: computeHandStrength(base, isReversed, rules) }],
  };
}

function buildGroupAnalysis(cards, nonJokers, jokers, isReversed, rules) {
  const jokerRules = getJokerRules(rules);
  if (jokers.length > 0 && !jokerRules.allowInPair) {
    return { ok: false, code: ERROR_CODES.JOKER_NOT_ALLOWED, message: 'ペア・複数枚へのジョーカー混入は無効です。' };
  }

  const rankIndex = getRankIndex(nonJokers[0]);
  const sortedCards = sortCardsCanonical(cards);
  const naturalSuits = uniqueSortedNumbers(nonJokers.map(getSuit));
  const resolvedCards = nonJokers
    .slice()
    .sort((a, b) => getSuit(a) - getSuit(b))
    .map((cardId) => ({
      cardId,
      isJoker: false,
      rankIndex,
      suit: getSuit(cardId),
    }));

  for (const jId of jokers) {
    resolvedCards.push({
      cardId: jId,
      isJoker: true,
      rankIndex,
      suit: null,
    });
  }

  const base = {
    type: HAND_TYPES.GROUP,
    count: sortedCards.length,
    cards: sortedCards,
    resolvedCards,
    isPureJoker: false,
    isSpade3: false,
    jokerCount: jokers.length,
    baseRank: rankIndex,
    startRank: null,
    endRank: null,
    suit: null,
    suits: naturalSuits,
    lowRank: rankIndex,
    highRank: rankIndex,
    usesJokerAsWild: jokers.length > 0,
  };
  return {
    ok: true,
    interpretations: [{ ...base, strength: computeHandStrength(base, isReversed, rules) }],
  };
}

function buildStaircaseInterpretation(cards, nonJokers, jokers, startRank, suit, isReversed, rules) {
  const count = cards.length;
  const endRank = startRank + count - 1;
  const presentRanks = new Set(nonJokers.map(getRankIndex));
  const missingRanks = [];
  for (let r = startRank; r <= endRank; r += 1) {
    if (!presentRanks.has(r)) missingRanks.push(r);
  }
  if (missingRanks.length !== jokers.length) return null;

  const resolvedCards = nonJokers.map((cardId) => ({
    cardId,
    isJoker: false,
    rankIndex: getRankIndex(cardId),
    suit,
  }));
  for (let i = 0; i < jokers.length; i += 1) {
    resolvedCards.push({
      cardId: jokers[i],
      isJoker: true,
      rankIndex: missingRanks[i],
      suit,
    });
  }
  resolvedCards.sort((a, b) => a.rankIndex - b.rankIndex);

  const base = {
    type: HAND_TYPES.STAIRCASE,
    count,
    cards: sortCardsCanonical(cards),
    resolvedCards,
    isPureJoker: false,
    isSpade3: false,
    jokerCount: jokers.length,
    baseRank: null,
    startRank,
    endRank,
    suit,
    suits: [suit],
    lowRank: startRank,
    highRank: endRank,
    usesJokerAsWild: jokers.length > 0,
  };
  return { ...base, strength: computeHandStrength(base, isReversed, rules) };
}

function buildStaircaseAnalyses(cards, nonJokers, jokers, isReversed, rules) {
  if (!rules?.staircase) {
    return { ok: false, code: ERROR_CODES.STAIRCASE_DISABLED, message: '階段ルールは無効になっています。' };
  }
  const jokerRules = getJokerRules(rules);
  if (jokers.length > 0 && !jokerRules.allowInStaircase) {
    return { ok: false, code: ERROR_CODES.JOKER_NOT_ALLOWED, message: '階段へのジョーカー混入は無効です。' };
  }

  const suit = getSuit(nonJokers[0]);
  const ranks = nonJokers.map(getRankIndex).sort((a, b) => a - b);
  for (let i = 1; i < ranks.length; i += 1) {
    if (ranks[i] === ranks[i - 1]) {
      return { ok: false, code: ERROR_CODES.INVALID_HAND_COMBO, message: '階段に同じ数字のカードは含められません。' };
    }
  }

  const count = cards.length;
  const minRank = ranks[0];
  const maxRank = ranks[ranks.length - 1];
  const span = maxRank - minRank + 1;
  const gaps = span - ranks.length;

  if (gaps > jokers.length) {
    return { ok: false, code: ERROR_CODES.INVALID_HAND_COMBO, message: 'カードが連番になっていません。' };
  }

  const minStart = Math.max(0, maxRank - count + 1);
  const maxStart = Math.min(CARDS_PER_SUIT - count, minRank);
  const interpretations = [];

  for (let startRank = minStart; startRank <= maxStart; startRank += 1) {
    const interp = buildStaircaseInterpretation(cards, nonJokers, jokers, startRank, suit, isReversed, rules);
    if (interp) interpretations.push(interp);
  }

  if (interpretations.length === 0) {
    return { ok: false, code: ERROR_CODES.INVALID_HAND_COMBO, message: '有効な階段として構成できません。' };
  }
  return { ok: true, interpretations };
}

/**
 * 選択カードからあり得る役・解釈（階段のジョーカー両端配置など）をすべて返す。
 */
export function analyzeCardSelection(selectedCards, rules = {}, context = {}) {
  if (!Array.isArray(selectedCards) || selectedCards.length === 0) {
    return { ok: false, code: ERROR_CODES.EMPTY_SELECTION, message: 'カードが選択されていません。' };
  }
  for (const cardId of selectedCards) {
    if (!isValidCardId(cardId)) {
      return { ok: false, code: ERROR_CODES.INVALID_CARD_ID, message: `不正なカードIDです: ${cardId}` };
    }
  }
  if (hasDuplicateCards(selectedCards)) {
    return { ok: false, code: ERROR_CODES.DUPLICATE_CARDS, message: '同じカードが重複しています。' };
  }

  const isReversed = isEffectiveReversed(rules, context.isRevolution, context.is11Back);
  if (selectedCards.length === 1) {
    return buildSingleAnalysis(selectedCards[0], isReversed, rules);
  }

  const jokers = [];
  const nonJokers = [];
  for (const c of selectedCards) {
    if (isJoker(c)) jokers.push(c);
    else nonJokers.push(c);
  }

  if (nonJokers.length === 0) {
    return { ok: false, code: ERROR_CODES.INVALID_HAND_COMBO, message: 'ジョーカーのみの複数出しはできません。' };
  }

  const allSameRank = nonJokers.every((c) => getRankIndex(c) === getRankIndex(nonJokers[0]));
  if (allSameRank) {
    return buildGroupAnalysis(selectedCards, nonJokers, jokers, isReversed, rules);
  }

  const allSameSuit = nonJokers.every((c) => getSuit(c) === getSuit(nonJokers[0]));
  if (selectedCards.length >= 3 && allSameSuit) {
    return buildStaircaseAnalyses(selectedCards, nonJokers, jokers, isReversed, rules);
  }

  return {
    ok: false,
    code: ERROR_CODES.INVALID_HAND_COMBO,
    message: '出せる組み合わせ（同じ数字、または同スート3枚以上の階段）ではありません。',
  };
}

function resolveBindForCandidate(candidate, bindState, rules) {
  if (!bindState || bindState.type === BIND_TYPES.NONE) {
    return { ok: true, resolvedHand: candidate };
  }

  const jokerRules = getJokerRules(rules);
  if (candidate.isPureJoker) {
    if (jokerRules.ignoresBind) {
      return { ok: true, resolvedHand: candidate };
    }
    return {
      ok: false,
      code: ERROR_CODES.BIND_VIOLATION,
      message: '縛りルールによりジョーカーを出せません。',
    };
  }

  const requiredSuits = Array.isArray(bindState.suits) ? uniqueSortedNumbers(bindState.suits) : [];
  let updatedHand = candidate;

  if (candidate.type === HAND_TYPES.SINGLE) {
    if (!requiredSuits.includes(candidate.suit)) {
      return { ok: false, code: ERROR_CODES.BIND_VIOLATION, message: '縛りのスート（マーク）と一致しません。' };
    }
  } else if (candidate.type === HAND_TYPES.STAIRCASE) {
    if (!requiredSuits.includes(candidate.suit)) {
      return { ok: false, code: ERROR_CODES.BIND_VIOLATION, message: '縛りのスート（マーク）と一致しません。' };
    }
  } else if (candidate.type === HAND_TYPES.GROUP) {
    const requiredSet = new Set(requiredSuits);
    const naturalSuits = candidate.suits;
    const allMatch = naturalSuits.every((s) => requiredSet.has(s));
    const missingSuits = requiredSuits.filter((s) => !naturalSuits.includes(s));

    if (!allMatch || missingSuits.length > candidate.jokerCount) {
      return { ok: false, code: ERROR_CODES.BIND_VIOLATION, message: '縛りのスート（マーク）と一致しません。' };
    }

    // 縛り条件でジョーカーのスートが一意に決まる場合は確定させる
    if (candidate.jokerCount > 0 && missingSuits.length === candidate.jokerCount) {
      let idx = 0;
      const resolvedCards = candidate.resolvedCards.map((entry) => {
        if (!entry.isJoker) return entry;
        const suit = missingSuits[idx];
        idx += 1;
        return { ...entry, suit };
      });
      updatedHand = {
        ...candidate,
        resolvedCards,
        suits: uniqueSortedNumbers([...naturalSuits, ...missingSuits]),
      };
    }
  }

  if (bindState.type === BIND_TYPES.GEKI && Number.isInteger(bindState.expectedRank)) {
    const candidateRank = candidate.type === HAND_TYPES.STAIRCASE
      ? candidate.startRank
      : candidate.baseRank;
    if (candidateRank !== bindState.expectedRank) {
      return { ok: false, code: ERROR_CODES.GEKI_BIND_VIOLATION, message: '激縛りの連番条件を満たしていません。' };
    }
  }

  return { ok: true, resolvedHand: updatedHand };
}

function evaluateCandidateAgainstField(candidate, field, bindState, rules, isReversed) {
  // スペ3返し：場の単体ジョーカーに対する単体♠3は常に合法
  if (rules?.spade3Return && field.isPureJoker && candidate.isSpade3) {
    return { ok: true, resolvedHand: candidate, isSpade3Return: true };
  }

  if (candidate.count !== field.count) {
    return { ok: false, code: ERROR_CODES.COUNT_MISMATCH, message: `場の枚数（${field.count}枚）と一致していません。` };
  }

  if (candidate.type !== field.type) {
    return { ok: false, code: ERROR_CODES.TYPE_MISMATCH, message: '場の出し方（単体・ペア等・階段）と一致していません。' };
  }

  const fieldStrength = computeHandStrength(field, isReversed, rules);
  const candidateStrength = computeHandStrength(candidate, isReversed, rules);
  if (candidateStrength <= fieldStrength) {
    return { ok: false, code: ERROR_CODES.NOT_STRONG_ENOUGH, message: '場のカードより強いカードを出してください。' };
  }

  const bindResult = resolveBindForCandidate(candidate, bindState, rules);
  if (!bindResult.ok) return bindResult;

  return {
    ok: true,
    resolvedHand: { ...bindResult.resolvedHand, strength: candidateStrength },
    isSpade3Return: false,
  };
}

/**
 * プレイヤーの提出カードが現在の場・ルール・手札に対して合法かを検証する。
 */
export function validatePlay(
  selectedCards,
  hand,
  field = null,
  bindState = null,
  rules = {},
  context = {}
) {
  const analysis = analyzeCardSelection(selectedCards, rules, context);
  if (!analysis.ok) return analysis;

  if (Array.isArray(hand) && !isHandInInventory(selectedCards, hand)) {
    return { ok: false, code: ERROR_CODES.CARDS_NOT_IN_HAND, message: '手札にないカードが含まれています。' };
  }

  const isReversed = isEffectiveReversed(rules, context.isRevolution, context.is11Back);
  let candidates = analysis.interpretations;

  if (Number.isInteger(context.preferredStartRank)) {
    const filtered = candidates.filter((c) => c.startRank === context.preferredStartRank);
    if (filtered.length > 0) candidates = filtered;
  }

  if (!field) {
    // 親で場が空のときは、最も標準的（強さ最小で温存寄り）または指定解釈を返す
    const chosen = candidates.slice().sort((a, b) => a.strength - b.strength)[0];
    return {
      ok: true,
      hand: chosen,
      interpretations: candidates,
      isSpade3Return: false,
    };
  }

  let firstFailure = null;
  const validOptions = [];

  for (const candidate of candidates) {
    const check = evaluateCandidateAgainstField(candidate, field, bindState, rules, isReversed);
    if (check.ok) {
      validOptions.push(check);
    } else if (!firstFailure) {
      firstFailure = check;
    }
  }

  if (validOptions.length === 0) {
    return firstFailure ?? { ok: false, code: ERROR_CODES.INVALID_HAND_COMBO, message: 'そのカードは出せません。' };
  }

  validOptions.sort((a, b) => a.resolvedHand.strength - b.resolvedHand.strength);
  return {
    ok: true,
    hand: validOptions[0].resolvedHand,
    interpretations: validOptions.map((v) => v.resolvedHand),
    isSpade3Return: validOptions[0].isSpade3Return,
  };
}

function generateCombinations(items, k) {
  const result = [];
  if (k === 0) return [[]];
  if (k > items.length) return result;
  const chosen = [];
  function dfs(start) {
    if (chosen.length === k) {
      result.push(chosen.slice());
      return;
    }
    const need = k - chosen.length;
    for (let i = start; i <= items.length - need; i += 1) {
      chosen.push(items[i]);
      dfs(i + 1);
      chosen.pop();
    }
  }
  dfs(0);
  return result;
}

/**
 * 現在の手札・場・縛り・ルールから出せる合法手を重複なく列挙する。
 * （パスは含まない。呼び出し側が必要に応じてPASSを追加する。）
 */
export function enumerateLegalPlays(
  hand,
  field = null,
  bindState = null,
  rules = {},
  context = {}
) {
  if (!Array.isArray(hand) || hand.length === 0) return [];

  const isReversed = isEffectiveReversed(rules, context.isRevolution, context.is11Back);
  const jokerRules = getJokerRules(rules);

  const jokers = [];
  const byRank = Array.from({ length: CARDS_PER_SUIT }, () => []);
  const bySuit = Array.from({ length: SUIT_COUNT }, () => []);

  for (const cardId of hand) {
    if (isJoker(cardId)) {
      jokers.push(cardId);
    } else if (isValidCardId(cardId)) {
      byRank[getRankIndex(cardId)].push(cardId);
      bySuit[getSuit(cardId)].push(cardId);
    }
  }

  for (let r = 0; r < CARDS_PER_SUIT; r += 1) {
    byRank[r].sort((a, b) => getSuit(a) - getSuit(b));
  }
  for (let s = 0; s < SUIT_COUNT; s += 1) {
    bySuit[s].sort((a, b) => getRankIndex(a) - getRankIndex(b));
  }

  const hasJoker = jokers.length > 0;
  const jokerCard = hasJoker ? jokers[0] : null;
  const seenKeys = new Set();
  const plays = [];

  function pushIfValid(candidate, isSpade3Return = false) {
    const key = `${candidate.type}:${candidate.cards.join(',')}:${candidate.startRank ?? ''}:${candidate.suits.join(',')}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    plays.push({ ...candidate, isSpade3Return });
  }

  function considerCandidate(candidate) {
    if (!field) {
      pushIfValid(candidate, false);
      return;
    }
    const check = evaluateCandidateAgainstField(candidate, field, bindState, rules, isReversed);
    if (check.ok) {
      pushIfValid(check.resolvedHand, check.isSpade3Return);
    }
  }

  // 1. 単体（SINGLE）
  if (!field || field.type === HAND_TYPES.SINGLE) {
    for (const cardId of hand) {
      if (isJoker(cardId) && !jokerRules.allowAsSingle) continue;
      const res = buildSingleAnalysis(cardId, isReversed, rules);
      if (res.ok) considerCandidate(res.interpretations[0]);
    }
  }

  // 2. 同ランク複数（GROUP）
  if (!field || field.type === HAND_TYPES.GROUP) {
    const minSize = field ? field.count : 2;
    const maxSize = field ? field.count : 5;

    for (let r = 0; r < CARDS_PER_SUIT; r += 1) {
      const rankCards = byRank[r];
      if (rankCards.length === 0) continue;

      for (let size = minSize; size <= maxSize; size += 1) {
        // ジョーカーなし
        if (rankCards.length >= size) {
          for (const combo of generateCombinations(rankCards, size)) {
            const res = buildGroupAnalysis(combo, combo, [], isReversed, rules);
            if (res.ok) considerCandidate(res.interpretations[0]);
          }
        }
        // ジョーカー1枚込み
        if (hasJoker && jokerRules.allowInPair && rankCards.length >= size - 1 && size >= 2) {
          for (const combo of generateCombinations(rankCards, size - 1)) {
            const full = combo.concat([jokerCard]);
            const res = buildGroupAnalysis(full, combo, [jokerCard], isReversed, rules);
            if (res.ok) considerCandidate(res.interpretations[0]);
          }
        }
      }
    }
  }

  // 3. 階段（STAIRCASE）
  if (rules?.staircase && (!field || field.type === HAND_TYPES.STAIRCASE)) {
    const minLen = field ? field.count : 3;
    const maxLen = field ? field.count : CARDS_PER_SUIT;

    for (let s = 0; s < SUIT_COUNT; s += 1) {
      const suitCards = bySuit[s];
      if (suitCards.length < (hasJoker && jokerRules.allowInStaircase ? minLen - 1 : minLen)) {
        continue;
      }

      const cardByRank = new Map();
      for (const c of suitCards) {
        cardByRank.set(getRankIndex(c), c);
      }

      for (let len = minLen; len <= maxLen; len += 1) {
        for (let start = 0; start <= CARDS_PER_SUIT - len; start += 1) {
          const present = [];
          for (let r = start; r < start + len; r += 1) {
            if (cardByRank.has(r)) present.push(cardByRank.get(r));
          }

          if (present.length === len) {
            const interp = buildStaircaseInterpretation(present, present, [], start, s, isReversed, rules);
            if (interp) considerCandidate(interp);

            // 全札揃っていても1枚をジョーカーに差し替え可能
            if (hasJoker && jokerRules.allowInStaircase) {
              for (let dropIdx = 0; dropIdx < present.length; dropIdx += 1) {
                const sub = present.slice(0, dropIdx).concat(present.slice(dropIdx + 1));
                const full = sub.concat([jokerCard]);
                const jInterp = buildStaircaseInterpretation(full, sub, [jokerCard], start, s, isReversed, rules);
                if (jInterp) considerCandidate(jInterp);
              }
            }
          } else if (hasJoker && jokerRules.allowInStaircase && present.length === len - 1) {
            const full = present.concat([jokerCard]);
            const jInterp = buildStaircaseInterpretation(full, present, [jokerCard], start, s, isReversed, rules);
            if (jInterp) considerCandidate(jInterp);
          }
        }
      }
    }
  }

  return plays;
}
