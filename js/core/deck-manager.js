import {
  JOKER_ID,
  SUIT_COUNT,
  TOTAL_STANDARD_CARDS,
  getEffectiveStrength,
  getRankIndex,
  getSuit,
  isJoker,
  isValidCardId,
} from './constants.js';
import { createRng } from './rng.js';

export function createDeck(jokerCount = 1) {
  if (jokerCount !== 0 && jokerCount !== 1) {
    throw new RangeError(`Only jokerCount 0 or 1 is supported. Received: ${jokerCount}`);
  }
  const deck = new Array(TOTAL_STANDARD_CARDS + jokerCount);
  for (let i = 0; i < TOTAL_STANDARD_CARDS; i += 1) {
    deck[i] = i;
  }
  if (jokerCount === 1) {
    deck[TOTAL_STANDARD_CARDS] = JOKER_ID;
  }
  return deck;
}

export function shuffleDeck(deck, rng = createRng()) {
  if (!Array.isArray(deck)) {
    throw new TypeError('shuffleDeck expects an array.');
  }
  return rng.shuffle(deck);
}

export function dealCards(deck, playerCount = 4, startSeat = 0) {
  if (!Number.isInteger(playerCount) || playerCount < 2) {
    throw new RangeError(`Invalid playerCount: ${playerCount}`);
  }
  const normalizedStart = ((startSeat % playerCount) + playerCount) % playerCount;
  const hands = Array.from({ length: playerCount }, () => []);
  for (let i = 0; i < deck.length; i += 1) {
    const seat = (normalizedStart + i) % playerCount;
    hands[seat].push(deck[i]);
  }
  return hands;
}

export function sortHand(hand, options = {}) {
  const {
    isReversed = false,
    jokerLast = true,
    suitOrder = [0, 1, 2, 3],
  } = options;

  const suitRank = new Array(SUIT_COUNT).fill(0);
  for (let i = 0; i < suitOrder.length; i += 1) {
    suitRank[suitOrder[i]] = i;
  }

  return hand.slice().sort((a, b) => {
    const aJoker = isJoker(a);
    const bJoker = isJoker(b);
    if (aJoker && bJoker) return 0;
    if (aJoker) return jokerLast ? 1 : -1;
    if (bJoker) return jokerLast ? -1 : 1;

    const strA = getEffectiveStrength(getRankIndex(a), isReversed);
    const strB = getEffectiveStrength(getRankIndex(b), isReversed);
    if (strA !== strB) return strA - strB;

    return suitRank[getSuit(a)] - suitRank[getSuit(b)];
  });
}

export function createAndDeal(options = {}) {
  const {
    seed,
    rng = createRng(seed),
    playerCount = 4,
    jokerCount = 1,
    startSeat = 0,
    sort = true,
    isReversed = false,
  } = options;

  const deck = shuffleDeck(createDeck(jokerCount), rng);
  const rawHands = dealCards(deck, playerCount, startSeat);
  const hands = sort
    ? rawHands.map((hand) => sortHand(hand, { isReversed }))
    : rawHands;

  return {
    seed: rng.seed,
    deck,
    hands,
  };
}

export function findCardOwner(hands, cardId) {
  for (let seat = 0; seat < hands.length; seat += 1) {
    if (hands[seat].includes(cardId)) return seat;
  }
  return -1;
}

export function verifyDeckIntegrity(hands, expectedJokerCount = 1) {
  const expectedTotal = TOTAL_STANDARD_CARDS + expectedJokerCount;
  const seen = new Set();
  const duplicates = [];
  const invalidIds = [];
  let totalCards = 0;

  for (const hand of hands) {
    for (const cardId of hand) {
      totalCards += 1;
      if (!isValidCardId(cardId) || (expectedJokerCount === 0 && isJoker(cardId))) {
        invalidIds.push(cardId);
        continue;
      }
      if (seen.has(cardId)) {
        duplicates.push(cardId);
      } else {
        seen.add(cardId);
      }
    }
  }

  const missing = [];
  for (let id = 0; id < TOTAL_STANDARD_CARDS; id += 1) {
    if (!seen.has(id)) missing.push(id);
  }
  if (expectedJokerCount === 1 && !seen.has(JOKER_ID)) {
    missing.push(JOKER_ID);
  }

  return {
    valid:
      totalCards === expectedTotal &&
      duplicates.length === 0 &&
      missing.length === 0 &&
      invalidIds.length === 0,
    totalCards,
    expectedTotal,
    duplicates,
    missing,
    invalidIds,
  };
}

export function pickStrongestCards(
  hand,
  count,
  isReversed = false,
  jokerAlwaysStrongest = true
) {
  if (count <= 0 || hand.length === 0) return [];
  const takeCount = Math.min(count, hand.length);
  const sorted = hand.slice().sort((a, b) => {
    const aJoker = isJoker(a);
    const bJoker = isJoker(b);
    if (aJoker && bJoker) return 0;
    if (aJoker) return jokerAlwaysStrongest ? -1 : 1;
    if (bJoker) return jokerAlwaysStrongest ? 1 : -1;

    const strA = getEffectiveStrength(getRankIndex(a), isReversed);
    const strB = getEffectiveStrength(getRankIndex(b), isReversed);
    if (strA !== strB) return strB - strA;
    return getSuit(a) - getSuit(b);
  });
  return sorted.slice(0, takeCount);
}

export function removeCardsFromHand(hand, cardsToRemove) {
  const removeCounts = new Map();
  for (const cardId of cardsToRemove) {
    if (removeCounts.has(cardId)) {
      throw new Error(`Duplicate card in removal list: ${cardId}`);
    }
    removeCounts.set(cardId, 1);
  }

  const remaining = [];
  for (const cardId of hand) {
    if (removeCounts.has(cardId)) {
      removeCounts.delete(cardId);
    } else {
      remaining.push(cardId);
    }
  }

  if (removeCounts.size > 0) {
    const missingIds = Array.from(removeCounts.keys()).join(', ');
    throw new Error(`Cards not found in hand: ${missingIds}`);
  }
  return remaining;
}
