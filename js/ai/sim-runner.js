import {
  BIND_TYPES,
  GAME_PHASES,
  HAND_TYPES,
  PENDING_TYPES,
  SUITS,
  getEffectiveStrength,
  getRankIndex,
  getSuit,
  isEffectiveReversed,
  isJoker,
} from '../core/constants.js';
import { sortHand } from '../core/deck-manager.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import { enumerateLegalPlays } from '../core/hand-validator.js';
import { assertObservationIsFair, deepFreeze } from '../core/observation-builder.js';
import {
  checkFoulFinish,
  computeRuleHash,
  detectCardEffects,
  normalizeRules,
} from '../rules/rule-engine.js';
import { chooseAiAction, getDifficultyInfo } from './ai-manager.js';
import {
  buildDeckIds,
  computeNextBindState,
  getNextActiveSeat,
} from './ai-move-gen.js';
import { createSeededRng } from './belief-sampler.js';
import { removeCardsFromHand } from './hand-evaluator.js';
import { extractHandFeatures } from './model-agent.js';

const STATUS_ACTIVE = PLAYER_STATUS.ACTIVE ?? 'ACTIVE';
const STATUS_FINISHED = PLAYER_STATUS.FINISHED ?? 'FINISHED';
const STATUS_FOUL = PLAYER_STATUS.FOUL ?? 'FOUL';
const STATUS_MIYAKO = PLAYER_STATUS.MIYAKO_OCHI ?? 'MIYAKO_OCHI';

export function participantFromId(id) {
  const info = getDifficultyInfo(id);
  return {
    id,
    name: info ? info.labelJa : String(id),
    difficulty: id,
    model: info?.isCustomModel ? info.model : null,
  };
}

export function dealDeterministicHands(seed, jokerCount = 1) {
  const rng = createSeededRng(seed);
  const deck = buildDeckIds(jokerCount);
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  const hands = [[], [], [], []];
  for (let i = 0; i < deck.length; i += 1) {
    hands[i % 4].push(deck[i]);
  }
  return hands;
}

function findDiamond3Seat(hands) {
  for (let s = 0; s < 4; s += 1) {
    for (const c of hands[s]) {
      if (!isJoker(c) && getSuit(c) === SUITS.DIAMOND && getEffectiveStrength(getRankIndex(c), false) === 0) {
        return s;
      }
    }
  }
  return 0;
}

function sanitizeField(field) {
  if (!field) return null;
  return {
    type: field.type,
    count: field.count,
    cards: field.cards.slice(),
    resolvedCards: (field.resolvedCards ?? []).map((e) => ({
      cardId: e.cardId,
      isJoker: e.isJoker,
      rankIndex: e.rankIndex,
      suit: e.suit,
    })),
    isPureJoker: Boolean(field.isPureJoker),
    isSpade3: Boolean(field.isSpade3),
    jokerCount: field.jokerCount ?? 0,
    baseRank: field.baseRank ?? null,
    startRank: field.startRank ?? null,
    endRank: field.endRank ?? null,
    suit: field.suit ?? null,
    suits: (field.suits ?? []).slice(),
    lowRank: field.lowRank ?? null,
    highRank: field.highRank ?? null,
    usesJokerAsWild: Boolean(field.usesJokerAsWild),
    strength: field.strength ?? 0,
    owner: field.owner,
  };
}

function buildFairSimObservation(sim, viewerSeat) {
  const isReversed = isEffectiveReversed(sim.rules, sim.isRevolution, sim.is11Back);
  const myHand = sortHand(sim.hands[viewerSeat], { isReversed });
  const handCounts = sim.hands.map((h) => h.length);
  const playerMeta = sim.participants.map((p, s) => ({
    seat: s,
    name: p.name,
    isHuman: false,
    controlType: 'AI',
    difficulty: p.difficulty,
    modelId: p.model?.id ?? null,
    prevClass: sim.prevClasses[s] ?? null,
    currentClass: null,
    status: sim.statuses[s],
    rank: sim.ranks[s],
    handCount: handCounts[s],
  }));

  const pending = sim.pendingQueue.length > 0 ? sim.pendingQueue[0] : null;
  return deepFreeze({
    sessionId: sim.sessionId,
    matchId: sim.matchId,
    roundNumber: 1,
    roundsPerSession: 1,
    viewerSeat,
    playerCount: 4,
    phase: sim.phase,
    rules: structuredClone(sim.rules),
    ruleHash: sim.ruleHash,
    myHand,
    handCounts,
    playerMeta,
    ranks: sim.ranks.slice(),
    turnSeat: sim.turnSeat,
    turnNumber: sim.turnNumber,
    direction: sim.direction,
    consecutivePasses: sim.consecutivePasses,
    lastPlaySeat: sim.lastPlaySeat,
    isRevolution: sim.isRevolution,
    is11Back: sim.is11Back,
    isReversed,
    bindState: {
      type: sim.bindState.type,
      suits: sim.bindState.suits.slice(),
      expectedRank: sim.bindState.expectedRank ?? null,
    },
    field: sanitizeField(sim.field),
    discardPile: sim.discardPile.slice(),
    playedHistory: sim.playedHistory.map((e) => ({ ...e, cards: e.cards.slice() })),
    passHistory: sim.passHistory.map((e) => ({ ...e })),
    myPrivateEvents: [],
    pendingAction: pending
      ? {
          type: pending.type,
          seat: pending.seat,
          targetSeat: pending.targetSeat ?? null,
          requiredCount: pending.requiredCount,
          canAct: pending.seat === viewerSeat,
        }
      : null,
    exchangeInfo: null,
    roundSummary: null,
  });
}

function getNextFinishRank(sim) {
  for (let r = 1; r <= 4; r += 1) {
    if (!sim.ranks.includes(r)) return r;
  }
  return 4;
}

function getNextBottomRank(sim) {
  for (let r = 4; r >= 1; r -= 1) {
    if (!sim.ranks.includes(r)) return r;
  }
  return 4;
}

function countActive(sim) {
  let c = 0;
  for (let s = 0; s < 4; s += 1) {
    if (sim.statuses[s] === STATUS_ACTIVE && sim.hands[s].length > 0) c += 1;
  }
  return c;
}

function finishRemaining(sim) {
  const activeSeats = [];
  for (let s = 0; s < 4; s += 1) {
    if (sim.statuses[s] === STATUS_ACTIVE) activeSeats.push(s);
  }
  activeSeats.sort((a, b) => sim.hands[a].length - sim.hands[b].length);
  for (const s of activeSeats) {
    sim.ranks[s] = getNextFinishRank(sim);
    sim.statuses[s] = STATUS_FINISHED;
  }
  sim.phase = GAME_PHASES.ROUND_OVER;
}

function resetField(sim, leadSeat) {
  if (sim.field?.cards?.length) sim.discardPile.push(...sim.field.cards);
  sim.field = null;
  sim.is11Back = false;
  sim.bindState = { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
  sim.consecutivePasses = 0;
  if (leadSeat >= 0 && sim.statuses[leadSeat] === STATUS_ACTIVE && sim.hands[leadSeat].length > 0) {
    sim.turnSeat = leadSeat;
  } else {
    sim.turnSeat = getNextActiveSeat(sim.statuses, leadSeat >= 0 ? leadSeat : sim.turnSeat, sim.direction, 1);
  }
}

function matchLegalPlay(legalPlays, action) {
  if (!action || action.type !== 'PLAY' || !Array.isArray(action.cards)) return null;
  const targetKey = action.cards.slice().sort((a, b) => a - b).join(',');
  const matches = legalPlays.filter(
    (p) => p.cards.slice().sort((a, b) => a - b).join(',') === targetKey
  );
  if (matches.length === 0) return null;
  if (matches.length > 1 && Number.isInteger(action.preferredStartRank)) {
    const exact = matches.find((p) => p.startRank === action.preferredStartRank);
    if (exact) return exact;
  }
  return matches[0];
}

function applyMiyakoOchi(sim, winnerSeat) {
  if (!sim.rules.miyakoOchi) return;
  for (let s = 0; s < 4; s += 1) {
    if (s === winnerSeat) continue;
    if (sim.prevClasses[s] === 'DAIFUGO' && sim.statuses[s] === STATUS_ACTIVE && sim.ranks[s] == null) {
      sim.discardPile.push(...sim.hands[s]);
      sim.hands[s] = [];
      sim.ranks[s] = getNextBottomRank(sim);
      sim.statuses[s] = STATUS_MIYAKO;
    }
  }
}

function decideSeatAction(sim, seat, verifyFairness, seedOffset) {
  const obs = buildFairSimObservation(sim, seat);
  if (verifyFairness) {
    const check = assertObservationIsFair(obs);
    if (!check.valid) throw new Error(`Fairness error: ${check.reason}`);
  }
  const p = sim.participants[seat];
  return chooseAiAction(obs, {
    difficulty: p.difficulty,
    model: p.model ?? undefined,
    verifyFairness: false,
    seed: (sim.seed ^ ((sim.turnNumber + 1) * 2654435761) ^ (seat * 40503) ^ seedOffset) >>> 0,
  });
}

function handleAfterPending(sim) {
  if (sim.pendingQueue.length > 0) return;
  const after = sim.postPending;
  sim.postPending = null;
  sim.phase = GAME_PHASES.PLAYING;
  if (!after) return;

  if (countActive(sim) <= 1) {
    finishRemaining(sim);
    return;
  }
  if (after.resetField) {
    resetField(sim, after.seat);
  } else {
    sim.turnSeat = getNextActiveSeat(sim.statuses, after.seat, sim.direction, after.skipSteps);
  }
}

export function runSimulatedRound({
  hands,
  rules,
  participants,
  matchId = 'sim',
  seed = 1,
  prevClasses = [null, null, null, null],
  verifyFairness = false,
  recordTrajectories = false,
  maxTurns = 220,
}) {
  const normRules = normalizeRules(rules);
  const sim = {
    sessionId: 'sim-session',
    matchId,
    seed: (seed >>> 0) || 1,
    rules: normRules,
    ruleHash: computeRuleHash(normRules),
    participants,
    hands: hands.map((h) => h.slice()),
    prevClasses: prevClasses.slice(),
    statuses: [STATUS_ACTIVE, STATUS_ACTIVE, STATUS_ACTIVE, STATUS_ACTIVE],
    ranks: [null, null, null, null],
    phase: GAME_PHASES.PLAYING,
    field: null,
    discardPile: [],
    playedHistory: [],
    passHistory: [],
    bindState: { type: BIND_TYPES.NONE, suits: [], expectedRank: null },
    isRevolution: false,
    is11Back: false,
    direction: 1,
    consecutivePasses: 0,
    lastPlaySeat: -1,
    turnSeat: 0,
    turnNumber: 0,
    pendingQueue: [],
    postPending: null,
    fallbackCount: 0,
  };

  sim.turnSeat =
    normRules.session?.firstRoundStarter === 'SEAT_0' ? 0 : findDiamond3Seat(sim.hands);

  const trajectories = recordTrajectories ? [[], [], [], []] : null;
  let fairnessChecked = false;
  let stepGuard = 0;

  while (sim.phase !== GAME_PHASES.ROUND_OVER && stepGuard < maxTurns * 2) {
    stepGuard += 1;

    if (sim.phase === GAME_PHASES.WAITING_PENDING && sim.pendingQueue.length > 0) {
      const task = sim.pendingQueue.shift();
      const seat = task.seat;
      const hand = sim.hands[seat];
      const need = Math.min(task.requiredCount, hand.length);
      if (need > 0) {
        // 一時的に再投入して観測を作ったあと消費する
        sim.pendingQueue.unshift(task);
        let chosen = [];
        try {
          const act = decideSeatAction(sim, seat, verifyFairness && !fairnessChecked, 17);
          fairnessChecked = true;
          if (Array.isArray(act?.cards)) {
            const avail = new Set(hand);
            chosen = act.cards.filter((c) => avail.has(c)).slice(0, need);
          }
        } catch {
          sim.fallbackCount += 1;
        }
        sim.pendingQueue.shift();
        if (chosen.length < need) {
          sim.fallbackCount += 1;
          const rest = hand.filter((c) => !chosen.includes(c));
          chosen = chosen.concat(rest.slice(0, need - chosen.length));
        }

        sim.hands[seat] = removeCardsFromHand(sim.hands[seat], chosen);
        if (task.type === PENDING_TYPES.TEN_DISCARD) {
          sim.discardPile.push(...chosen);
        } else if (task.type === PENDING_TYPES.SEVEN_PASS && task.targetSeat >= 0) {
          sim.hands[task.targetSeat].push(...chosen);
        }

        if (sim.hands[seat].length === 0 && sim.statuses[seat] === STATUS_ACTIVE) {
          sim.ranks[seat] = getNextFinishRank(sim);
          sim.statuses[seat] = STATUS_FINISHED;
        }
      }
      handleAfterPending(sim);
      continue;
    }

    if (sim.turnNumber >= maxTurns || countActive(sim) <= 1) {
      finishRemaining(sim);
      break;
    }

    const seat = sim.turnSeat;
    if (seat < 0 || sim.statuses[seat] !== STATUS_ACTIVE) {
      sim.turnSeat = getNextActiveSeat(sim.statuses, Math.max(0, seat), sim.direction, 1);
      continue;
    }

    sim.turnNumber += 1;
    const isRev = isEffectiveReversed(sim.rules, sim.isRevolution, sim.is11Back);
    const legalPlays = enumerateLegalPlays(
      sim.hands[seat],
      sim.field,
      sim.bindState,
      sim.rules,
      { isRevolution: sim.isRevolution, is11Back: sim.is11Back }
    );

    if (recordTrajectories && trajectories[seat].length < 24) {
      trajectories[seat].push(extractHandFeatures(sim.hands[seat], sim.rules, isRev));
    }

    let action = null;
    try {
      action = decideSeatAction(sim, seat, verifyFairness && !fairnessChecked, 0);
      fairnessChecked = true;
    } catch {
      sim.fallbackCount += 1;
      action = null;
    }

    let chosenPlay = matchLegalPlay(legalPlays, action);
    if (!chosenPlay && action?.type !== 'PASS') {
      sim.fallbackCount += 1;
      if (!sim.field && legalPlays.length > 0) chosenPlay = legalPlays[0];
    }

    if (!chosenPlay) {
      // PASS
      if (!sim.field && legalPlays.length > 0) {
        chosenPlay = legalPlays[0];
        sim.fallbackCount += 1;
      } else {
        sim.passHistory.push({
          seat,
          turnNumber: sim.turnNumber,
          fieldStrength: sim.field?.strength ?? -1,
        });
        sim.consecutivePasses += 1;
        const activeCount = countActive(sim);
        const ownerActive =
          sim.field &&
          sim.statuses[sim.field.owner] === STATUS_ACTIVE &&
          sim.hands[sim.field.owner].length > 0;
        const needed = ownerActive ? activeCount - 1 : activeCount;
        if (sim.field && sim.consecutivePasses >= Math.max(1, needed)) {
          resetField(sim, sim.field.owner);
        } else {
          sim.turnSeat = getNextActiveSeat(sim.statuses, seat, sim.direction, 1);
        }
        continue;
      }
    }

    // PLAY
    const prevField = sim.field;
    const isS3Ret = Boolean(
      chosenPlay.isSpade3Return ||
      (prevField?.isPureJoker && chosenPlay.isSpade3 && sim.rules.spade3Return)
    );
    const effects = detectCardEffects(chosenPlay, isS3Ret, sim.rules);
    const hadFirst = sim.ranks.includes(1);

    sim.hands[seat] = removeCardsFromHand(sim.hands[seat], chosenPlay.cards);
    sim.consecutivePasses = 0;
    sim.lastPlaySeat = seat;
    sim.playedHistory.push({
      seat,
      turnNumber: sim.turnNumber,
      cards: chosenPlay.cards.slice(),
      type: chosenPlay.type,
      strength: chosenPlay.strength,
    });

    if (effects.triggersRevolution) sim.isRevolution = !sim.isRevolution;
    if (effects.triggersElevenBack) sim.is11Back = !sim.is11Back;
    if (effects.triggersNineReverse) sim.direction *= -1;

    if (prevField?.cards?.length) sim.discardPile.push(...prevField.cards);

    const willReset = Boolean(effects.triggersEightCut || effects.triggersSpade3Return);
    const skipSteps = 1 + (effects.fiveSkipCount > 0 ? effects.fiveSkipCount : 0);

    if (willReset) {
      sim.discardPile.push(...chosenPlay.cards);
      sim.field = null;
      sim.is11Back = false;
      sim.bindState = { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
    } else {
      sim.bindState = computeNextBindState(prevField, chosenPlay, sim.bindState, sim.rules, isRev);
      sim.field = {
        ...chosenPlay,
        owner: seat,
        cards: chosenPlay.cards.slice(),
        suits: (chosenPlay.suits ?? []).slice(),
      };
    }

    // 上がり判定
    if (sim.hands[seat].length === 0) {
      const foul = checkFoulFinish(chosenPlay, effects, isRev, sim.rules);
      if (foul.isFoul) {
        sim.statuses[seat] = STATUS_FOUL;
        sim.ranks[seat] = getNextBottomRank(sim);
      } else {
        const assigned = getNextFinishRank(sim);
        sim.ranks[seat] = assigned;
        sim.statuses[seat] = STATUS_FINISHED;
        if (!hadFirst && assigned === 1) {
          applyMiyakoOchi(sim, seat);
        }
      }
      if (countActive(sim) <= 1) {
        finishRemaining(sim);
        break;
      }
    }

    // 7渡し / 10捨てのキュー
    if (sim.hands[seat].length > 0 && (effects.sevenPassCount > 0 || effects.tenDiscardCount > 0)) {
      if (effects.sevenPassCount > 0) {
        const targetSeat = getNextActiveSeat(sim.statuses, seat, sim.direction, 1);
        if (targetSeat >= 0) {
          sim.pendingQueue.push({
            type: PENDING_TYPES.SEVEN_PASS,
            seat,
            targetSeat,
            requiredCount: effects.sevenPassCount,
          });
        }
      }
      if (effects.tenDiscardCount > 0) {
        sim.pendingQueue.push({
          type: PENDING_TYPES.TEN_DISCARD,
          seat,
          targetSeat: null,
          requiredCount: effects.tenDiscardCount,
        });
      }
    }

    if (sim.pendingQueue.length > 0) {
      sim.phase = GAME_PHASES.WAITING_PENDING;
      sim.postPending = { resetField: willReset, seat, skipSteps };
      continue;
    }

    if (willReset) {
      resetField(sim, seat);
    } else {
      sim.turnSeat = getNextActiveSeat(sim.statuses, seat, sim.direction, skipSteps);
    }
  }

  return {
    finalRanks: sim.ranks.map((r) => r ?? 4),
    statuses: sim.statuses,
    turnCount: sim.turnNumber,
    fallbackCount: sim.fallbackCount,
    trajectories,
  };
}

/**
 * 同一配牌を4席すべてローテーションして4ゲーム実行（公平比較）。
 * returns: 各参加者インデックス [0..3] の { ranks, totalRank, wins, lasts, fallbacks }
 */
export function runDuplicateDealSet({
  participants4,
  rules,
  seed,
  verifyFairness = false,
  recordTrajectories = false,
}) {
  const normRules = normalizeRules(rules);
  const dealt = dealDeterministicHands(seed, normRules.joker?.count ?? 1);
  const stats = participants4.map(() => ({
    ranks: [],
    totalRank: 0,
    wins: 0,
    lasts: 0,
    fallbacks: 0,
    trajectories: recordTrajectories ? [] : null,
  }));

  for (let rot = 0; rot < 4; rot += 1) {
    const seatedParticipants = [0, 1, 2, 3].map((seat) => participants4[(seat + rot) % 4]);
    const res = runSimulatedRound({
      hands: dealt,
      rules: normRules,
      participants: seatedParticipants,
      matchId: `dup_${seed}_r${rot}`,
      seed: (seed + rot * 97) >>> 0,
      verifyFairness: verifyFairness && rot === 0,
      recordTrajectories,
    });

    for (let seat = 0; seat < 4; seat += 1) {
      const pIdx = (seat + rot) % 4;
      const r = res.finalRanks[seat];
      stats[pIdx].ranks.push(r);
      stats[pIdx].totalRank += r;
      if (r === 1) stats[pIdx].wins += 1;
      if (r === 4) stats[pIdx].lasts += 1;
      stats[pIdx].fallbacks += res.fallbackCount;
      if (recordTrajectories && res.trajectories?.[seat]?.length) {
        stats[pIdx].trajectories.push({
          features: res.trajectories[seat],
          reward: r === 1 ? 1.0 : r === 2 ? 0.45 : r === 3 ? -0.25 : -1.0,
        });
      }
    }
  }

  return stats;
}
