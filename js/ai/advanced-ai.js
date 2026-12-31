import {
  BIND_TYPES,
  GAME_PHASES,
  HAND_TYPES,
  PENDING_TYPES,
} from '../core/constants.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import { checkFoulFinish, detectCardEffects } from '../rules/rule-engine.js';
import {
  buildUnseenStats,
  computeNextBindState,
  generateLegalPlays,
  getActorSeatFromObs,
  getMinOpponentCount,
  getNextActiveSeat,
  isEffectivelyReversed,
} from './ai-move-gen.js';
import { createSeededRng, sampleOpponentHands } from './belief-sampler.js';
import {
  chooseRemovalCards,
  evaluateHandValue,
  evaluatePassHeuristic,
  evaluatePlayHeuristic,
  removeCardsFromHand,
} from './hand-evaluator.js';

export const ADVANCED_AI_PROFILES = Object.freeze([
  Object.freeze({ id: 'Normal', level: 3, mode: 'heuristic_normal', worlds: 0, maxCandidates: 99, maxPlies: 0, budgetMs: 25, usePassModel: false }),
  Object.freeze({ id: 'Advanced', level: 4, mode: 'heuristic_advanced', worlds: 0, maxCandidates: 99, maxPlies: 0, budgetMs: 30, usePassModel: false }),
  Object.freeze({ id: 'Hard', level: 5, mode: 'heuristic_hard', worlds: 0, maxCandidates: 99, maxPlies: 0, budgetMs: 40, usePassModel: true }),
  Object.freeze({ id: 'Expert', level: 6, mode: 'expectimax_1ply', worlds: 8, maxCandidates: 10, maxPlies: 0, budgetMs: 75, usePassModel: true }),
  Object.freeze({ id: 'Master', level: 7, mode: 'ismcts', worlds: 18, maxCandidates: 14, maxPlies: 64, budgetMs: 135, usePassModel: false }),
  Object.freeze({ id: 'Grandmaster', level: 8, mode: 'ismcts', worlds: 32, maxCandidates: 18, maxPlies: 76, budgetMs: 220, usePassModel: true }),
  Object.freeze({ id: 'God Mode', level: 9, mode: 'ismcts_god', worlds: 52, maxCandidates: 24, maxPlies: 88, budgetMs: 280, usePassModel: true }),
]);

const PROFILE_MAP = new Map(ADVANCED_AI_PROFILES.map((p) => [p.id, p]));

export function getAdvancedProfile(difficultyId) {
  return PROFILE_MAP.get(difficultyId) ?? null;
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function toPassAction(seat) {
  return { type: 'PASS', seat };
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

function makeSimState(obs, sampledHands, actorSeat) {
  const statuses = [0, 1, 2, 3].map((s) => obs.playerMeta?.[s]?.status ?? PLAYER_STATUS.ACTIVE);
  const ranks = [0, 1, 2, 3].map((s) => obs.playerMeta?.[s]?.rank ?? obs.ranks?.[s] ?? null);
  const prevClasses = [0, 1, 2, 3].map((s) => obs.playerMeta?.[s]?.prevClass ?? null);

  return {
    hands: sampledHands.map((h) => h.slice()),
    statuses,
    ranks,
    prevClasses,
    field: obs.field ? { ...obs.field, cards: obs.field.cards.slice(), suits: obs.field.suits.slice() } : null,
    discardPile: Array.isArray(obs.discardPile) ? obs.discardPile.slice() : [],
    bindState: obs.bindState
      ? { type: obs.bindState.type, suits: obs.bindState.suits.slice(), expectedRank: obs.bindState.expectedRank ?? null }
      : { type: BIND_TYPES.NONE, suits: [], expectedRank: null },
    isRevolution: Boolean(obs.isRevolution),
    is11Back: Boolean(obs.is11Back),
    direction: obs.direction === -1 ? -1 : 1,
    turnSeat: actorSeat,
    passCount: Number.isInteger(obs.consecutivePasses) ? obs.consecutivePasses : 0,
    rules: obs.rules,
  };
}

function countActivePlayers(sim) {
  let cnt = 0;
  for (let s = 0; s < 4; s += 1) {
    if (sim.statuses[s] === PLAYER_STATUS.ACTIVE && sim.hands[s].length > 0) cnt += 1;
  }
  return cnt;
}

function assignRemainingLastPlace(sim) {
  for (let s = 0; s < 4; s += 1) {
    if (sim.statuses[s] === PLAYER_STATUS.ACTIVE) {
      sim.ranks[s] = getNextFinishRank(sim);
      sim.statuses[s] = 'FINISHED';
    }
  }
}

function resetSimField(sim, nextOwnerSeat) {
  if (sim.field?.cards?.length) {
    sim.discardPile.push(...sim.field.cards);
  }
  sim.field = null;
  sim.is11Back = false;
  sim.bindState = { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
  sim.passCount = 0;
  if (nextOwnerSeat >= 0 && sim.statuses[nextOwnerSeat] === PLAYER_STATUS.ACTIVE) {
    sim.turnSeat = nextOwnerSeat;
  } else {
    sim.turnSeat = getNextActiveSeat(
      sim.statuses,
      nextOwnerSeat >= 0 ? nextOwnerSeat : sim.turnSeat,
      sim.direction,
      1
    );
  }
}

function makePseudoObs(sim, seat) {
  return {
    viewerSeat: seat,
    myHand: sim.hands[seat],
    field: sim.field,
    discardPile: sim.discardPile,
    bindState: sim.bindState,
    isRevolution: sim.isRevolution,
    is11Back: sim.is11Back,
    isReversed: sim.isRevolution !== sim.is11Back,
    direction: sim.direction,
    rules: sim.rules,
    playerMeta: [0, 1, 2, 3].map((s) => ({
      seat: s,
      handCount: sim.hands[s].length,
      status: sim.statuses[s],
      rank: sim.ranks[s],
      prevClass: sim.prevClasses[s],
    })),
  };
}

function applyMiyakoOchiIfNeeded(sim, winnerSeat) {
  if (!sim.rules?.miyakoOchi) return;
  for (let s = 0; s < 4; s += 1) {
    if (s === winnerSeat) continue;
    if (sim.prevClasses[s] === 'DAIFUGO' && sim.statuses[s] === PLAYER_STATUS.ACTIVE && sim.ranks[s] == null) {
      sim.discardPile.push(...sim.hands[s]);
      sim.hands[s] = [];
      sim.ranks[s] = getNextBottomRank(sim);
      sim.statuses[s] = 'MIYAKO_OCHI';
    }
  }
}

function applySimAction(sim, move) {
  const seat = sim.turnSeat;
  if (seat < 0) return;

  if (!move || move.isPass) {
    sim.passCount += 1;
    const activeCount = countActivePlayers(sim);
    const ownerActive =
      sim.field &&
      sim.statuses[sim.field.owner] === PLAYER_STATUS.ACTIVE &&
      sim.hands[sim.field.owner].length > 0;
    const neededPasses = ownerActive ? activeCount - 1 : activeCount;
    if (sim.field && sim.passCount >= Math.max(1, neededPasses)) {
      resetSimField(sim, sim.field.owner);
    } else {
      sim.turnSeat = getNextActiveSeat(sim.statuses, seat, sim.direction, 1);
    }
    return;
  }

  const prevField = sim.field;
  const hadFirstPlace = sim.ranks.includes(1);
  const isReversed = sim.isRevolution !== sim.is11Back;
  const effects = detectCardEffects(move, move.isSpade3Return, sim.rules);

  sim.hands[seat] = removeCardsFromHand(sim.hands[seat], move.cards);
  sim.passCount = 0;

  if (effects.triggersRevolution) sim.isRevolution = !sim.isRevolution;
  if (effects.triggersElevenBack) sim.is11Back = !sim.is11Back;
  if (effects.triggersNineReverse) sim.direction *= -1;

  if (effects.tenDiscardCount > 0 && sim.hands[seat].length > 0) {
    const disc = chooseRemovalCards(
      sim.hands[seat],
      Math.min(effects.tenDiscardCount, sim.hands[seat].length),
      makePseudoObs(sim, seat),
      true
    );
    sim.hands[seat] = removeCardsFromHand(sim.hands[seat], disc);
    sim.discardPile.push(...disc);
  }

  if (effects.sevenPassCount > 0 && sim.hands[seat].length > 0) {
    const target = getNextActiveSeat(sim.statuses, seat, sim.direction, 1);
    if (target >= 0) {
      const give = chooseRemovalCards(
        sim.hands[seat],
        Math.min(effects.sevenPassCount, sim.hands[seat].length),
        makePseudoObs(sim, seat),
        true
      );
      sim.hands[seat] = removeCardsFromHand(sim.hands[seat], give);
      sim.hands[target].push(...give);
    }
  }

  // 上がり・反則上がり・都落ち
  if (sim.hands[seat].length === 0) {
    const foul = checkFoulFinish(move, effects, isReversed, sim.rules);
    if (foul.isFoul) {
      sim.statuses[seat] = 'FOUL';
      sim.ranks[seat] = getNextBottomRank(sim);
    } else {
      const assigned = getNextFinishRank(sim);
      sim.ranks[seat] = assigned;
      sim.statuses[seat] = 'FINISHED';
      if (!hadFirstPlace && assigned === 1) {
        applyMiyakoOchiIfNeeded(sim, seat);
      }
    }
    if (countActivePlayers(sim) <= 1) {
      assignRemainingLastPlace(sim);
      return;
    }
  }

  // 前の場札を捨て札に送る
  if (prevField?.cards?.length) {
    sim.discardPile.push(...prevField.cards);
  }

  if (effects.triggersEightCut || effects.triggersSpade3Return) {
    sim.discardPile.push(...move.cards);
    sim.field = null;
    sim.is11Back = false;
    sim.bindState = { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
    sim.turnSeat = sim.statuses[seat] === PLAYER_STATUS.ACTIVE
      ? seat
      : getNextActiveSeat(sim.statuses, seat, sim.direction, 1);
    return;
  }

  sim.bindState = computeNextBindState(prevField, move, sim.bindState, sim.rules, isReversed);
  sim.field = {
    ...move,
    owner: seat,
    cards: move.cards.slice(),
    suits: Array.isArray(move.suits) ? move.suits.slice() : [],
  };
  const skipSteps = 1 + (effects.fiveSkipCount > 0 ? effects.fiveSkipCount : 0);
  sim.turnSeat = getNextActiveSeat(sim.statuses, seat, sim.direction, skipSteps);
}

function rankToReward(rank) {
  if (rank === 1) return 1.0;
  if (rank === 2) return 0.45;
  if (rank === 3) return -0.25;
  return -1.0;
}

function evaluateSimForSeat(sim, mySeat) {
  if (sim.ranks[mySeat] != null) return rankToReward(sim.ranks[mySeat]);
  const isRev = sim.isRevolution !== sim.is11Back;
  const myVal = evaluateHandValue(sim.hands[mySeat], sim.rules, isRev);
  let oppBest = -Infinity;
  for (let s = 0; s < 4; s += 1) {
    if (s === mySeat || sim.statuses[s] !== PLAYER_STATUS.ACTIVE) continue;
    const v = evaluateHandValue(sim.hands[s], sim.rules, isRev);
    if (v > oppBest) oppBest = v;
  }
  const diff = oppBest === -Infinity ? myVal : myVal - oppBest;
  return Math.max(-0.95, Math.min(0.95, Math.tanh(diff / 420)));
}

function pickRolloutMove(sim, rng, deterministic = false) {
  const seat = sim.turnSeat;
  const hand = sim.hands[seat];
  if (seat < 0 || !hand || hand.length === 0) return { isPass: true };

  const legal = generateLegalPlays(hand, sim.field, sim.bindState, sim.rules, {
    isRevolution: sim.isRevolution,
    is11Back: sim.is11Back,
  });
  if (legal.length === 0) return { isPass: true };

  const pseudo = makePseudoObs(sim, seat);
  const passScore = sim.field ? evaluatePassHeuristic(pseudo, seat) : -99999;

  let best = null;
  let bestScore = -Infinity;
  let second = null;
  let secondScore = -Infinity;

  for (const play of legal) {
    const sc = evaluatePlayHeuristic(play, pseudo, seat, { tier: 'advanced' });
    if (sc > bestScore) {
      second = best;
      secondScore = bestScore;
      best = play;
      bestScore = sc;
    } else if (sc > secondScore) {
      second = play;
      secondScore = sc;
    }
  }

  if (sim.field && passScore > bestScore + 15) return { isPass: true };
  if (!deterministic && second && bestScore - secondScore < 42 && rng() < 0.24) return second;
  return best;
}

function simulatePlayout(sim, mySeat, maxPlies, rng) {
  let ply = 0;
  while (ply < maxPlies && countActivePlayers(sim) > 1 && sim.ranks[mySeat] == null) {
    if (sim.turnSeat < 0) break;
    const mv = pickRolloutMove(sim, rng, false);
    applySimAction(sim, mv);
    ply += 1;
  }
  return evaluateSimForSeat(sim, mySeat);
}

function findGuaranteedWinMove(legalPlays, obs) {
  const isReversed = isEffectivelyReversed(obs);
  const rules = obs.rules;

  // 1) 即上がり（非反則）
  for (const play of legalPlays) {
    if (play.cards.length === obs.myHand.length) {
      const fx = detectCardEffects(play, play.isSpade3Return, rules);
      const foul = checkFoulFinish(play, fx, isReversed, rules);
      if (!foul.isFoul) return play;
    }
  }

  // 2) 8切り・スペ3返しで場を流してから残り全枚数を1手で非反則上がり（確定2手詰め）
  for (const play of legalPlays) {
    const fx = detectCardEffects(play, play.isSpade3Return, rules);
    if (!fx.triggersEightCut && !fx.triggersSpade3Return) continue;
    const rem = removeCardsFromHand(obs.myHand, play.cards);
    if (rem.length === 0 || rem.length > 5) continue;
    const nextCtx = {
      isRevolution: fx.triggersRevolution ? !obs.isRevolution : Boolean(obs.isRevolution),
      is11Back: false,
    };
    const nextPlays = generateLegalPlays(
      rem,
      null,
      { type: BIND_TYPES.NONE, suits: [], expectedRank: null },
      rules,
      nextCtx
    );
    for (const np of nextPlays) {
      if (np.cards.length !== rem.length) continue;
      const fx2 = detectCardEffects(np, np.isSpade3Return, rules);
      const foul2 = checkFoulFinish(np, fx2, nextCtx.isRevolution, rules);
      if (!foul2.isFoul) return play;
    }
  }

  return null;
}

/**
 * Lv3〜Lv9（Normal〜God Mode）のメインエントリーポイント。
 * 公開情報オブジェクト（PlayerObservation）のみを受け取り、
 * 既存 ai-engine.js と完全互換の行動オブジェクトを返す。
 */
export function chooseAdvancedAction(observation, difficultyId = 'Normal', options = {}) {
  const startTime = nowMs();
  const profile = getAdvancedProfile(difficultyId) ?? ADVANCED_AI_PROFILES[0];
  const seat = getActorSeatFromObs(observation);

  if (observation.phase === GAME_PHASES.EXCHANGING) {
    const task = observation.exchangeInfo?.myRequiredTask;
    if (!task) return null;
    const cards = chooseRemovalCards(observation.myHand, task.count, observation, true);
    return { type: 'EXCHANGE', seat, cards };
  }

  if (observation.phase === GAME_PHASES.WAITING_PENDING) {
    const pending = observation.pendingAction;
    if (!pending || !pending.canAct) return null;
    const cards = chooseRemovalCards(
      observation.myHand,
      pending.requiredCount,
      observation,
      true
    );
    return { type: pending.type, seat, cards };
  }

  if (observation.phase !== GAME_PHASES.PLAYING || observation.turnSeat !== seat) {
    return null;
  }

  const legalPlays = generateLegalPlays(
    observation.myHand,
    observation.field,
    observation.bindState,
    observation.rules,
    { isRevolution: observation.isRevolution, is11Back: observation.is11Back }
  );

  if (legalPlays.length === 0) return toPassAction(seat);

  // 即上がり（Lv3以上）／確定2手詰め（Lv5以上）
  if (profile.level >= 5) {
    const forced = findGuaranteedWinMove(legalPlays, observation);
    if (forced) return toPlayAction(seat, forced);
  } else {
    const isRev = isEffectivelyReversed(observation);
    for (const play of legalPlays) {
      if (play.cards.length === observation.myHand.length) {
        const fx = detectCardEffects(play, play.isSpade3Return, observation.rules);
        if (!checkFoulFinish(play, fx, isRev, observation.rules).isFoul) {
          return toPlayAction(seat, play);
        }
      }
    }
  }

  const unseenStats = profile.level >= 5 ? buildUnseenStats(observation) : null;
  const tier =
    profile.mode === 'heuristic_normal'
      ? 'normal'
      : profile.mode === 'heuristic_advanced'
        ? 'advanced'
        : 'hard';

  const scored = legalPlays.map((play) => ({
    play,
    score: evaluatePlayHeuristic(play, observation, seat, { tier, unseenStats }),
  }));
  scored.sort((a, b) => b.score - a.score);

  const passScore = observation.field ? evaluatePassHeuristic(observation, seat) : -99999;

  // Lv3 Normal / Lv4 Advanced / Lv5 Hard（探索なし）
  if (
    profile.mode === 'heuristic_normal' ||
    profile.mode === 'heuristic_advanced' ||
    profile.mode === 'heuristic_hard'
  ) {
    if (observation.field && passScore > scored[0].score) return toPassAction(seat);
    return toPlayAction(seat, scored[0].play);
  }

  // 探索候補（PASSも正式な候補に含める）
  const candidates = scored.slice(0, profile.maxCandidates).map((x) => ({
    ...x.play,
    isPass: false,
    prior: x.score,
  }));
  if (observation.field) {
    candidates.push({ isPass: true, cards: [], prior: passScore });
  }
  if (candidates.length === 1) {
    return candidates[0].isPass ? toPassAction(seat) : toPlayAction(seat, candidates[0]);
  }

  const rng = createSeededRng(
    options.seed ?? ((Date.now() ^ ((observation.turnNumber ?? 0) * 2654435761)) >>> 0)
  );
  const stats = candidates.map(() => ({ n: 0, sum: 0 }));
  const deadline = startTime + (getMinOpponentCount(observation.playerMeta, seat) <= 2 ? profile.budgetMs * 1.2 : profile.budgetMs);

  // Lv6 Expert: 1-ply Expectimax（相手1手の応手後に局面評価）
  if (profile.mode === 'expectimax_1ply') {
    for (let w = 0; w < profile.worlds; w += 1) {
      if (nowMs() >= deadline && w >= 2) break;
      const sampledHands = sampleOpponentHands(observation, rng, { usePassModel: profile.usePassModel });
      for (let i = 0; i < candidates.length; i += 1) {
        if (nowMs() >= deadline && w >= 1) break;
        const sim = makeSimState(observation, sampledHands, seat);
        applySimAction(sim, candidates[i]);
        // まだ次が他プレイヤーの手番なら合理的応手1手を適用して期待評価する
        if (sim.ranks[seat] == null && sim.turnSeat >= 0 && sim.turnSeat !== seat && countActivePlayers(sim) > 1) {
          const reply = pickRolloutMove(sim, rng, true);
          applySimAction(sim, reply);
        }
        const val = evaluateSimForSeat(sim, seat);
        stats[i].n += 1;
        stats[i].sum += val;
      }
    }
  } else {
    // Lv7 Master / Lv8 Grandmaster / Lv9 God Mode: マルチワールド IS-MCTS（UCB1）
    const explorationC = profile.mode === 'ismcts_god' ? 0.54 : 0.7;
    const maxTotalSims = Math.max(candidates.length * 4, profile.worlds * Math.min(8, candidates.length));
    let totalSims = 0;

    for (let i = 0; i < candidates.length && nowMs() < deadline; i += 1) {
      const sampledHands = sampleOpponentHands(observation, rng, { usePassModel: profile.usePassModel });
      const sim = makeSimState(observation, sampledHands, seat);
      applySimAction(sim, candidates[i]);
      const r = simulatePlayout(sim, seat, profile.maxPlies, rng);
      stats[i].n += 1;
      stats[i].sum += r;
      totalSims += 1;
    }

    while (totalSims < maxTotalSims && nowMs() < deadline) {
      let pickIdx = 0;
      let bestUcb = -Infinity;
      const logT = Math.log(Math.max(2, totalSims));
      for (let i = 0; i < candidates.length; i += 1) {
        const st = stats[i];
        const mean = st.n > 0 ? st.sum / st.n : 0;
        const ucb = mean + explorationC * Math.sqrt(logT / Math.max(1, st.n));
        if (ucb > bestUcb) {
          bestUcb = ucb;
          pickIdx = i;
        }
      }
      const sampledHands = sampleOpponentHands(observation, rng, { usePassModel: profile.usePassModel });
      const sim = makeSimState(observation, sampledHands, seat);
      applySimAction(sim, candidates[pickIdx]);
      const r = simulatePlayout(sim, seat, profile.maxPlies, rng);
      stats[pickIdx].n += 1;
      stats[pickIdx].sum += r;
      totalSims += 1;
    }
  }

  let bestIdx = 0;
  let bestMetric = -Infinity;
  for (let i = 0; i < candidates.length; i += 1) {
    const st = stats[i];
    if (st.n === 0) continue;
    const mean = st.sum / st.n;
    const priorTie = Math.tanh(candidates[i].prior / 600) * 0.04;
    const metric = mean + priorTie;
    if (metric > bestMetric) {
      bestMetric = metric;
      bestIdx = i;
    }
  }

  const chosen = candidates[bestIdx];
  return chosen.isPass ? toPassAction(seat) : toPlayAction(seat, chosen);
}
