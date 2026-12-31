export const TOTAL_STANDARD_CARDS = 52;
export const JOKER_ID = 52;
export const TOTAL_CARDS_WITH_JOKER = 53;
export const CARDS_PER_SUIT = 13;

export const SUIT_COUNT = 4;
export const SUITS = Object.freeze({
  SPADE: 0,
  HEART: 1,
  DIAMOND: 2,
  CLUB: 3,
});

export const SUIT_CODES = Object.freeze(['S', 'H', 'D', 'C']);
export const SUIT_SYMBOLS = Object.freeze(['♠', '♥', '♦', '♣']);
export const SUIT_COLORS = Object.freeze(['black', 'red', 'red', 'black']);

// 大富豪の通常時の強さ順（インデックスが大きいほど強い）
export const RANK_LABELS = Object.freeze([
  '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2',
]);

export const RANK_3 = 0;
export const RANK_4 = 1;
export const RANK_5 = 2;
export const RANK_6 = 3;
export const RANK_7 = 4;
export const RANK_8 = 5;
export const RANK_9 = 6;
export const RANK_10 = 7;
export const RANK_J = 8;
export const RANK_Q = 9;
export const RANK_K = 10;
export const RANK_A = 11;
export const RANK_2 = 12;

// 単体ジョーカーの強さ（通常札の最大12を上回る値）
export const JOKER_SINGLE_STRENGTH = 13;

export const SPADE_3_ID = SUITS.SPADE * CARDS_PER_SUIT + RANK_3; // 0
export const DIAMOND_3_ID = SUITS.DIAMOND * CARDS_PER_SUIT + RANK_3; // 26

export const PLAYER_CLASSES = Object.freeze({
  DAIFUGO: 'DAIFUGO',
  FUGO: 'FUGO',
  HEIMIN: 'HEIMIN',
  HINMIN: 'HINMIN',
  DAIHINMIN: 'DAIHINMIN',
});

export const CLASS_LABELS_JA = Object.freeze({
  DAIFUGO: '大富豪',
  FUGO: '富豪',
  HEIMIN: '平民',
  HINMIN: '貧民',
  DAIHINMIN: '大貧民',
});

// 4人対戦は平民を割り当てず4階級、将来の5人拡張時に平民を使用
export const CLASS_ORDER_BY_COUNT = Object.freeze({
  4: Object.freeze([
    PLAYER_CLASSES.DAIFUGO,
    PLAYER_CLASSES.FUGO,
    PLAYER_CLASSES.HINMIN,
    PLAYER_CLASSES.DAIHINMIN,
  ]),
  5: Object.freeze([
    PLAYER_CLASSES.DAIFUGO,
    PLAYER_CLASSES.FUGO,
    PLAYER_CLASSES.HEIMIN,
    PLAYER_CLASSES.HINMIN,
    PLAYER_CLASSES.DAIHINMIN,
  ]),
});

export const GAME_PHASES = Object.freeze({
  IDLE: 'IDLE',
  EXCHANGING: 'EXCHANGING',
  PLAYING: 'PLAYING',
  WAITING_PENDING: 'WAITING_PENDING',
  ROUND_OVER: 'ROUND_OVER',
  SESSION_OVER: 'SESSION_OVER',
});

export const HAND_TYPES = Object.freeze({
  SINGLE: 'SINGLE',
  GROUP: 'GROUP',
  STAIRCASE: 'STAIRCASE',
});

export const BIND_TYPES = Object.freeze({
  NONE: 'NONE',
  SUIT: 'SUIT',
  GEKI: 'GEKI',
});

export const PENDING_TYPES = Object.freeze({
  NONE: 'NONE',
  SEVEN_PASS: 'SEVEN_PASS',
  TEN_DISCARD: 'TEN_DISCARD',
});

export const ERROR_CODES = Object.freeze({
  INVALID_CARD_ID: 'INVALID_CARD_ID',
  EMPTY_SELECTION: 'EMPTY_SELECTION',
  DUPLICATE_CARDS: 'DUPLICATE_CARDS',
  CARDS_NOT_IN_HAND: 'CARDS_NOT_IN_HAND',
  INVALID_HAND_COMBO: 'INVALID_HAND_COMBO',
  STAIRCASE_DISABLED: 'STAIRCASE_DISABLED',
  JOKER_NOT_ALLOWED: 'JOKER_NOT_ALLOWED',
  COUNT_MISMATCH: 'COUNT_MISMATCH',
  TYPE_MISMATCH: 'TYPE_MISMATCH',
  NOT_STRONG_ENOUGH: 'NOT_STRONG_ENOUGH',
  BIND_VIOLATION: 'BIND_VIOLATION',
  GEKI_BIND_VIOLATION: 'GEKI_BIND_VIOLATION',
});

export function isValidCardId(cardId) {
  return Number.isInteger(cardId) && cardId >= 0 && cardId <= JOKER_ID;
}

export function isJoker(cardId) {
  return cardId === JOKER_ID;
}

export function isSpade3(cardId) {
  return cardId === SPADE_3_ID;
}

export function isDiamond3(cardId) {
  return cardId === DIAMOND_3_ID;
}

export function makeCardId(suit, rankIndex) {
  if (!Number.isInteger(suit) || suit < 0 || suit >= SUIT_COUNT) {
    throw new RangeError(`Invalid suit index: ${suit}`);
  }
  if (!Number.isInteger(rankIndex) || rankIndex < 0 || rankIndex >= CARDS_PER_SUIT) {
    throw new RangeError(`Invalid rank index: ${rankIndex}`);
  }
  return suit * CARDS_PER_SUIT + rankIndex;
}

export function getSuit(cardId) {
  if (!isValidCardId(cardId) || isJoker(cardId)) return null;
  return Math.floor(cardId / CARDS_PER_SUIT);
}

export function getRankIndex(cardId) {
  if (!isValidCardId(cardId) || isJoker(cardId)) return null;
  return cardId % CARDS_PER_SUIT;
}

export function getSuitCode(suit) {
  return Number.isInteger(suit) && suit >= 0 && suit < SUIT_COUNT
    ? SUIT_CODES[suit]
    : null;
}

export function getSuitSymbol(suit) {
  return Number.isInteger(suit) && suit >= 0 && suit < SUIT_COUNT
    ? SUIT_SYMBOLS[suit]
    : null;
}

export function getRankLabel(rankIndex) {
  return Number.isInteger(rankIndex) && rankIndex >= 0 && rankIndex < CARDS_PER_SUIT
    ? RANK_LABELS[rankIndex]
    : null;
}

export function formatCard(cardId) {
  if (isJoker(cardId)) return 'JK';
  if (!isValidCardId(cardId)) return '??';
  return `${SUIT_SYMBOLS[getSuit(cardId)]}${RANK_LABELS[getRankIndex(cardId)]}`;
}

export function formatCards(cardIds) {
  if (!Array.isArray(cardIds) || cardIds.length === 0) return '(なし)';
  return cardIds.map(formatCard).join(' ');
}

export function isEffectiveReversed(rules, isRevolution = false, is11Back = false) {
  const revActive = Boolean(rules?.revolution) && Boolean(isRevolution);
  const backActive = Boolean(rules?.elevenBack) && Boolean(is11Back);
  return revActive !== backActive;
}

export function getEffectiveStrength(rankIndex, isReversed = false) {
  if (!Number.isInteger(rankIndex) || rankIndex < 0 || rankIndex >= CARDS_PER_SUIT) {
    throw new RangeError(`Invalid rank index: ${rankIndex}`);
  }
  return isReversed ? (CARDS_PER_SUIT - 1 - rankIndex) : rankIndex;
}
