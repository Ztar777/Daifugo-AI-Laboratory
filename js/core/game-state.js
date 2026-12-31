import { GAME_PHASES } from './constants.js';
import { computeRuleHash, createEmptyBindState, normalizeRules } from '../rules/rule-engine.js';

export const PLAYER_STATUS = Object.freeze({
  ACTIVE: 'ACTIVE',
  FINISHED: 'FINISHED',
  FOUL: 'FOUL',
  MIYAKO_OCHI: 'MIYAKO_OCHI',
});

let sessionCounter = 0;

function generateId(prefix) {
  sessionCounter += 1;
  const ts = Date.now().toString(36);
  const rand = Math.floor(Math.random() * 0xfffff).toString(36);
  return `${prefix}_${ts}_${sessionCounter}_${rand}`;
}

export function createDefaultPlayers(playerCount = 4, playerConfigs = []) {
  const players = [];
  for (let seat = 0; seat < playerCount; seat += 1) {
    const custom = playerConfigs[seat] ?? {};
    const isHuman = typeof custom.isHuman === 'boolean' ? custom.isHuman : seat === 0;
    players.push({
      seat,
      name: custom.name ?? (isHuman ? 'あなた' : `CPU ${seat}`),
      isHuman,
      controlType: isHuman ? 'HUMAN' : 'CPU',
      difficulty: isHuman ? null : (custom.difficulty ?? 'Normal'),
      modelId: isHuman ? null : (custom.modelId ?? null),
    });
  }
  return players;
}

export function createEmptyScoreboardEntry(player) {
  return {
    seat: player.seat,
    name: player.name,
    roundsPlayed: 0,
    wins: 0,
    rankCounts: {},
    totalRank: 0,
    foulCount: 0,
    miyakoOchiCount: 0,
  };
}

export function createEmptyRoundStats(playerCount) {
  return Array.from({ length: playerCount }, () => ({
    plays: 0,
    passes: 0,
    cardsPlayed: 0,
    revolutions: 0,
    eightCuts: 0,
    elevenBacks: 0,
    spade3Returns: 0,
    fiveSkips: 0,
    sevenPasses: 0,
    tenDiscards: 0,
    nineReverses: 0,
    foulReasons: [],
    miyakoOchi: false,
  }));
}

/**
 * 連戦または単発対戦のセッション初期状態を生成する。
 */
export function createSessionState(options = {}) {
  const rules = normalizeRules(options.rules);
  const playerCount = rules.session.playerCount;
  const players = createDefaultPlayers(playerCount, options.players ?? []);
  const seed = options.seed ?? null;

  return {
    sessionId: options.sessionId ?? generateId('sess'),
    matchId: null,
    rules,
    ruleHash: computeRuleHash(rules),
    playerCount,
    players,
    roundsPerSession: Number.isInteger(options.roundsPerSession)
      ? options.roundsPerSession
      : rules.session.roundsPerSession,
    recordDetailedLog: options.recordDetailedLog !== false,
    phase: GAME_PHASES.IDLE,
    currentRound: 0,
    prevClasses: new Array(playerCount).fill(null),
    roundClasses: new Array(playerCount).fill(null),
    scoreboard: players.map(createEmptyScoreboardEntry),
    roundHistory: [],

    // ラウンド固有状態
    roundSeed: seed,
    rngState: null,
    hands: Array.from({ length: playerCount }, () => []),
    playerStatuses: new Array(playerCount).fill(PLAYER_STATUS.ACTIVE),
    winOrder: [],
    bottomOrder: [],
    currentRanks: new Array(playerCount).fill(null),
    finalRanks: null,
    turnSeat: 0,
    turnNumber: 0,
    direction: 1,
    consecutivePasses: 0,
    lastPlaySeat: null,
    isRevolution: false,
    is11Back: false,
    bindState: createEmptyBindState(),
    field: null,
    discardPile: [],
    playedHistory: [],
    passHistory: [],
    privateTransfers: Array.from({ length: playerCount }, () => []),
    exchangeTasks: [],
    pendingQueue: [],
    postPending: null,
    actionLog: [],
    roundStats: createEmptyRoundStats(playerCount),
  };
}

/**
 * 新規ラウンド用の状態へ遷移したコピーを生成する。
 */
export function createInitialRoundState(
  sessionState,
  roundNumber,
  dealResult,
  rngStateAfterDeal,
  starterSeat,
  exchangeTasks = []
) {
  const playerCount = sessionState.playerCount;
  return {
    ...sessionState,
    matchId: generateId(`m_r${roundNumber}`),
    currentRound: roundNumber,
    roundSeed: dealResult.seed,
    rngState: rngStateAfterDeal,
    phase: exchangeTasks.length > 0 ? GAME_PHASES.EXCHANGING : GAME_PHASES.PLAYING,
    roundClasses: new Array(playerCount).fill(null),
    hands: dealResult.hands.map((hand) => hand.slice()),
    playerStatuses: new Array(playerCount).fill(PLAYER_STATUS.ACTIVE),
    winOrder: [],
    bottomOrder: [],
    currentRanks: new Array(playerCount).fill(null),
    finalRanks: null,
    turnSeat: starterSeat,
    turnNumber: 0,
    direction: 1,
    consecutivePasses: 0,
    lastPlaySeat: null,
    isRevolution: false,
    is11Back: false,
    bindState: createEmptyBindState(),
    field: null,
    discardPile: [],
    playedHistory: [],
    passHistory: [],
    privateTransfers: Array.from({ length: playerCount }, () => []),
    exchangeTasks: exchangeTasks.map((t) => ({ ...t, cards: t.cards.slice() })),
    pendingQueue: [],
    postPending: null,
    actionLog: [],
    roundStats: createEmptyRoundStats(playerCount),
  };
}

function cloneField(field) {
  if (!field) return null;
  return {
    ...field,
    cards: field.cards.slice(),
    resolvedCards: field.resolvedCards.map((c) => ({ ...c })),
    suits: field.suits.slice(),
  };
}

/**
 * 自己対戦の高速実行に耐える軽量クローン（JSON変換を使わない）。
 */
export function cloneState(state) {
  return {
    ...state,
    prevClasses: state.prevClasses.slice(),
    roundClasses: state.roundClasses ? state.roundClasses.slice() : null,
    scoreboard: state.scoreboard.map((entry) => ({
      ...entry,
      rankCounts: { ...entry.rankCounts },
    })),
    roundHistory: state.roundHistory.slice(),
    hands: state.hands.map((hand) => hand.slice()),
    playerStatuses: state.playerStatuses.slice(),
    winOrder: state.winOrder.slice(),
    bottomOrder: state.bottomOrder.slice(),
    currentRanks: state.currentRanks.slice(),
    finalRanks: state.finalRanks ? state.finalRanks.slice() : null,
    bindState: {
      ...state.bindState,
      suits: state.bindState.suits.slice(),
    },
    field: cloneField(state.field),
    discardPile: state.discardPile.slice(),
    playedHistory: state.playedHistory.slice(),
    passHistory: state.passHistory.slice(),
    privateTransfers: state.privateTransfers.map((arr) => arr.slice()),
    exchangeTasks: state.exchangeTasks.map((t) => ({ ...t, cards: t.cards.slice() })),
    pendingQueue: state.pendingQueue.map((p) => ({ ...p })),
    postPending: state.postPending ? { ...state.postPending } : null,
    actionLog: state.actionLog.slice(),
    roundStats: state.roundStats.map((s) => ({
      ...s,
      foulReasons: s.foulReasons.slice(),
    })),
  };
}

export function getActiveSeats(state) {
  const active = [];
  for (let seat = 0; seat < state.playerCount; seat += 1) {
    if (state.playerStatuses[seat] === PLAYER_STATUS.ACTIVE) {
      active.push(seat);
    }
  }
  return active;
}

/**
 * winOrder（上位から確定）と bottomOrder（最下位から確定）から、
 * 座席ごとの確定順位配列（未確定は null）を算出する。
 */
export function getSeatRankMap(state) {
  const ranks = new Array(state.playerCount).fill(null);
  for (let i = 0; i < state.winOrder.length; i += 1) {
    ranks[state.winOrder[i]] = i + 1;
  }
  for (let j = 0; j < state.bottomOrder.length; j += 1) {
    ranks[state.bottomOrder[j]] = state.playerCount - j;
  }
  return ranks;
}
