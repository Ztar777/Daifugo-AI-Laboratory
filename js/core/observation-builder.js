import { GAME_PHASES, isEffectiveReversed } from './constants.js';
import { sortHand } from './deck-manager.js';

const FORBIDDEN_OBSERVATION_KEYS = new Set([
  'hands',
  'otherHands',
  'deck',
  'rngState',
  'seed',
  'privateTransfers',
  'exchangeSubmissions',
]);

function deepCloneSafe(value) {
  if (Array.isArray(value)) return value.map(deepCloneSafe);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = deepCloneSafe(v);
    }
    return out;
  }
  return value;
}

export function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item, seen);
  } else {
    for (const key of Object.keys(value)) {
      deepFreeze(value[key], seen);
    }
  }
  return value;
}

function sanitizeField(field) {
  if (!field) return null;
  return {
    type: field.type,
    count: field.count,
    cards: field.cards.slice(),
    resolvedCards: field.resolvedCards.map((entry) => ({
      cardId: entry.cardId,
      isJoker: entry.isJoker,
      rankIndex: entry.rankIndex,
      suit: entry.suit,
    })),
    isPureJoker: field.isPureJoker,
    isSpade3: field.isSpade3,
    jokerCount: field.jokerCount,
    baseRank: field.baseRank,
    startRank: field.startRank,
    endRank: field.endRank,
    suit: field.suit,
    suits: field.suits.slice(),
    lowRank: field.lowRank,
    highRank: field.highRank,
    usesJokerAsWild: field.usesJokerAsWild,
    strength: field.strength,
    owner: field.owner,
  };
}

/**
 * 指定された座席（viewerSeat）が合法的に認識できる情報だけを抽出し、
 * deepFreeze した観測オブジェクト（PlayerObservation）を返す。
 * 他プレイヤーの手札・乱数状態・他者間の非公開カード移動は一切含めない。
 */
export function buildPlayerObservation(state, viewerSeat) {
  if (!Number.isInteger(viewerSeat) || viewerSeat < 0 || viewerSeat >= state.playerCount) {
    throw new RangeError(`Invalid viewerSeat: ${viewerSeat}`);
  }

  const isReversed = isEffectiveReversed(state.rules, state.isRevolution, state.is11Back);
  const myHand = sortHand(state.hands[viewerSeat] ?? [], { isReversed });
  const handCounts = state.hands.map((hand) => hand.length);

  const playerMeta = state.players.map((p, seat) => ({
    seat: p.seat,
    name: p.name,
    isHuman: p.isHuman,
    controlType: p.controlType,
    difficulty: p.difficulty,
    modelId: p.modelId,
    prevClass: state.prevClasses[seat] ?? null,
    currentClass: state.roundClasses?.[seat] ?? null,
    status: state.playerStatuses[seat],
    rank: state.finalRanks?.[seat] ?? state.currentRanks?.[seat] ?? null,
    handCount: handCounts[seat],
  }));

  const currentPending =
    Array.isArray(state.pendingQueue) && state.pendingQueue.length > 0
      ? state.pendingQueue[0]
      : null;

  const pendingAction = currentPending
    ? {
        type: currentPending.type,
        seat: currentPending.seat,
        targetSeat: currentPending.targetSeat ?? null,
        requiredCount: currentPending.requiredCount,
        canAct: currentPending.seat === viewerSeat,
      }
    : null;

  let exchangeInfo = null;
  if (state.phase === GAME_PHASES.EXCHANGING) {
    const publicTasks = state.exchangeTasks.map((t) => ({
      taskId: t.taskId,
      fromSeat: t.fromSeat,
      toSeat: t.toSeat,
      count: t.count,
      mode: t.mode,
      completed: t.completed,
    }));
    const myTask =
      state.exchangeTasks.find(
        (t) => !t.completed && t.mode === 'CHOOSE' && t.fromSeat === viewerSeat
      ) ?? null;

    exchangeInfo = {
      tasks: publicTasks,
      myRequiredTask: myTask
        ? {
            taskId: myTask.taskId,
            fromSeat: myTask.fromSeat,
            toSeat: myTask.toSeat,
            count: myTask.count,
          }
        : null,
    };
  }

  const observation = {
    sessionId: state.sessionId,
    matchId: state.matchId,
    roundNumber: state.currentRound,
    roundsPerSession: state.roundsPerSession,
    viewerSeat,
    playerCount: state.playerCount,
    phase: state.phase,
    rules: deepCloneSafe(state.rules),
    ruleHash: state.ruleHash,
    myHand,
    handCounts,
    playerMeta,
    ranks: state.finalRanks
      ? state.finalRanks.slice()
      : state.currentRanks
        ? state.currentRanks.slice()
        : new Array(state.playerCount).fill(null),
    turnSeat: state.turnSeat,
    turnNumber: state.turnNumber,
    direction: state.direction,
    consecutivePasses: state.consecutivePasses,
    lastPlaySeat: state.lastPlaySeat,
    isRevolution: state.isRevolution,
    is11Back: state.is11Back,
    isReversed,
    bindState: {
      type: state.bindState.type,
      suits: state.bindState.suits.slice(),
      expectedRank: state.bindState.expectedRank,
    },
    field: sanitizeField(state.field),
    discardPile: state.discardPile.slice(),
    playedHistory: deepCloneSafe(state.playedHistory),
    passHistory: deepCloneSafe(state.passHistory),
    myPrivateEvents: deepCloneSafe(state.privateTransfers[viewerSeat] ?? []),
    pendingAction,
    exchangeInfo,
    roundSummary:
      state.phase === GAME_PHASES.ROUND_OVER || state.phase === GAME_PHASES.SESSION_OVER
        ? deepCloneSafe(state.roundHistory[state.roundHistory.length - 1] ?? null)
        : null,
  };

  return deepFreeze(observation);
}

/**
 * 観測オブジェクトに禁止キー（他人の手札・乱数シード等）が混入していないか再帰検査する。
 * テストスイートの公平性チェックで使用する。
 */
export function assertObservationIsFair(observation) {
  if (!Object.isFrozen(observation)) {
    return { valid: false, reason: 'Observation root is not frozen.' };
  }

  const visited = new WeakSet();
  function walk(node, path) {
    if (node === null || typeof node !== 'object') return null;
    if (visited.has(node)) return null;
    visited.add(node);

    if (!Array.isArray(node)) {
      for (const key of Object.keys(node)) {
        if (FORBIDDEN_OBSERVATION_KEYS.has(key)) {
          return `Forbidden key detected: ${path}.${key}`;
        }
        const nested = walk(node[key], `${path}.${key}`);
        if (nested) return nested;
      }
    } else {
      for (let i = 0; i < node.length; i += 1) {
        const nested = walk(node[i], `${path}[${i}]`);
        if (nested) return nested;
      }
    }
    return null;
  }

  const error = walk(observation, 'observation');
  return error ? { valid: false, reason: error } : { valid: true, reason: null };
}
