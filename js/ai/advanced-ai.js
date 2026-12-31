import {
  BIND_TYPES,
  GAME_PHASES,
  PENDING_TYPES,
} from '../core/constants.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import { checkFoulFinish, detectCardEffects } from '../rules/rule-engine.js';
import {
  computeNextBindState,
  generateLegalPlays,
  getActorSeatFromObs,
  getMinOpponentCount,
  getNextActiveSeat,
  isEffectivelyReversed,
} from './ai-move-gen.js';
import {
  chooseExchangeCards,
  chooseSevenPassCards,
  chooseTenDiscardCards,
  evaluateHandValue,
  evaluatePassHeuristic,
  evaluatePlayHeuristic,
  removeCardsFromHand,
} from './hand-evaluator.js';
import { createSeededRng, sampleOpponentHands } from './belief-sampler.js';

export const ADVANCED_AI_PROFILES = Object.freeze([
  Object.freeze({ id: 'Normal', level: 3, labelJa: 'Lv3 Normal', worlds: 0, maxCandidates: 99, maxPlies: 0, budgetMs: 25, mode: 'heuristic_basic' }),
  Object.freeze({ id: 'Hard', level: 4, labelJa: 'Lv4 Hard', worlds: 0, maxCandidates: 99, maxPlies: 0, budgetMs: 30, mode: 'heuristic_tactical' }),
  Object.freeze({ id: 'Expert', level: 5, labelJa: 'Lv5 Expert', worlds: 4, maxCandidates: 10, maxPlies: 8, budgetMs: 50, mode: 'lookahead' }),
  Object.freeze({ id: 'Master', level: 6, labelJa: 'Lv6 Master', worlds: 6, maxCandidates: 12, maxPlies: 60, budgetMs: 90, mode: 'rollout' }),
  Object.freeze({ id: 'Grandmaster', level: 7, labelJa: 'Lv7 Grandmaster', worlds: 10, maxCandidates: 16, maxPlies: 72, budgetMs: 140, mode: 'rollout' }),
  Object.freeze({ id: 'Legend', level: 8, labelJa: 'Lv8 Legend', worlds: 28, maxCandidates: 20, maxPlies: 80, budgetMs: 210, mode: 'ismcts' }),
  Object.freeze({ id: 'GodMode', level: 9, labelJa: 'Lv9 God Mode', worlds: 48, maxCandidates: 26, maxPlies: 90, budgetMs: 300, mode: 'ismcts_exact' }),
]);

const PROFILE_MAP = new Map(ADVANCED_AI_PROFILES.map((p) => [p.id, p]));

export function getAdvancedProfile(difficultyId) {
  return PROFILE_MAP.get(difficultyId) ?? null;
}

export function isAdvancedDifficulty(difficultyId) {
  return PROFILE_MAP.has(difficultyId);
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function makeSimState(obs, sampledHands, actorSeat) {
  const statuses = [0, 1, 2, 3].map((s) => obs.playerMeta?.[s]?.status ?? PLAYER_STATUS.ACTIVE);
  const ranks = [0, 1, 2, 3].map((s) => obs.playerMeta?.[s]?.rank ?? null);
  const finishedOrder = ranks
    .map((r, s) => (r ? { r, s } : null))
    .filter(Boolean)
    .sort((a, b) => a.r - b.r)
    .map((x) => x.s);

  return {
    hands: sampledHands.map((h) => h.slice()),
    statuses,
    ranks,
    finishedCount: finishedOrder.length,
    field: obs.field ? { ...obs.field, cards: obs.field.cards?.slice() ?? [] } : null,
    bindState: obs.bindState ? { ...obs.bindState, suits: obs.bindState.suits?.slice() ?? [] } : { type: BIND_TYPES.NONE, suits: [], expectedRank: null },
    isRevolution: Boolean(obs.isRevolution),
    is11Back: Boolean(obs.is11Back),
    direction: obs.direction === -1 ? -1 : 1,
    turnSeat: actorSeat,
    passCount: 0,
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
      sim.finishedCount += 1;
      sim.ranks[s] = sim.finishedCount;
      sim.statuses[s] = 'FINISHED';
    }
  }
}

function resetSimField(sim, nextOwnerSeat) {
  sim.field = null;
  sim.is11Back = false;
  sim.bindState = { type: BIND_TYPES.NONE, suits: [], expectedRank: null };
  sim.passCount = 0;
  if (nextOwnerSeat >= 0 && sim.statuses[nextOwnerSeat] === PLAYER_STATUS.ACTIVE) {
    sim.turnSeat = nextOwnerSeat;
  } else {
    sim.turnSeat = getNextActiveSeat(sim.statuses, nextOwnerSeat >= 0 ? nextOwnerSeat : sim.turnSeat, sim.direction, 1);
  }
}

function makePseudoObs(sim, seat) {
  return {
    myHand: sim.hands[seat],
    field: sim.field,
    bindState: sim.bindState,
    isRevolution: sim.isRevolution,
    is11Back: sim.is11Back,
    isReversed: sim.isRevolution !== sim.is11Back,
    direction: sim.direction,
    rules: sim.rules,
    playerMeta: [0, 1, 2, 3].map((s) => ({
      handCount: sim.hands[s].length,
      status: sim.statuses[s],
      rank: sim.ranks[s],
    })),
  };
}

function applySimAction(sim, move) {
  const seat = sim.turnSeat;
  if (!move || move.isPass) {
    sim.passCount += 1;
    const activeCount = countActivePlayers(sim);
    const ownerActive = sim.field && sim.statuses[sim.field.owner] === PLAYER_STATUS.ACTIVE;
    const neededPasses = ownerActive ? activeCount - 1 : activeCount;
    if (sim.field && sim.passCount >= Math.max(1, neededPasses)) {
      resetSimField(sim, sim.field.owner);
    } else {
      sim.turnSeat = getNextActiveSeat(sim.statuses, seat, sim.direction, 1);
    }
    return;
  }

  const prevField = sim.field;
  const isReversed = sim.isRevolution !== sim.is11Back;
  const effects = detectCardEffects(move.hand, move.isSpade3Return, sim.rules);

  sim.hands[seat] = removeCardsFromHand(sim.hands[seat], move.cards);
  sim.passCount = 0;

  if (effects.triggersRevolution) sim.isRevolution = !sim.isRevolution;
  if (effects.triggersElevenBack) sim.is11Back = !sim.is11Back;
  if (effects.triggersNineReverse) sim.direction *= -1;

  // 10捨て・7渡しの軽量シミュレーション
  if (effects.tenDiscardCount > 0 && sim.hands[seat].length > 0) {
    const disc = chooseTenDiscardCards(sim.hands[seat], Math.min(effects.tenDiscardCount, sim.hands[seat].length), makePseudoObs(sim, seat));
    sim.hands[seat] = removeCardsFromHand(sim.hands[seat], disc);
  }
  if (effects.sevenPassCount > 0 && sim.hands[seat].length > 0) {
    const target = getNextActiveSeat(sim.statuses, seat, sim.direction, 1);
    if (target >= 0) {
      const give = chooseSevenPassCards(sim.hands[seat], Math.min(effects.sevenPassCount, sim.hands[seat].length), makePseudoObs(sim, seat));
      sim.hands[seat] = removeCardsFromHand(sim.hands[seat], give);
      sim.hands[target].push(...give);
    }
  }

  // 上がり判定
  if (sim.hands[seat].length === 0) {
    const foul = checkFoulFinish(move.hand, effects, isReversed, sim.rules);
    if (foul.isFoul) {
      sim.statuses[seat] = 'FOUL';
      sim.ranks[seat] = 4;
    } else {
      sim.finishedCount += 1;
      sim.ranks[seat] = sim.finishedCount;
      sim.statuses[seat] = 'FINISHED';
    }
    if (countActivePlayers(sim) <= 1) {
      assignRemainingLastPlace(sim);
      return;
    }
  }

  // 場流し判定（8切り・スペ3返し）
  if (effects.triggersEightCut || effects.triggersSpade3Return) {
    resetSimField(sim, sim.statuses[seat] === PLAYER_STATUS.ACTIVE ? seat : -1);
    return;
  }

  sim.bindState = computeNextBindState(prevField, move.hand, sim.bindState, sim.rules, isReversed);
  sim.field = { ...move.hand, owner: seat, cards: move.cards.slice() };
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

function pickRolloutMove(sim, rng) {
  const seat = sim.turnSeat;
  const hand = sim.hands[seat];
  if (seat < 0 || !hand || hand.length === 0) return { isPass: true };

  const ctx = { isRevolution: sim.isRevolution, is11Back: sim.is11Back };
  const legal = generateLegalPlays(hand, sim.field, sim.bindState, sim.rules, ctx, { fastMode: true });
  if (legal.length === 0) return { isPass: true };

  const pseudo = makePseudoObs(sim, seat);
  const passScore = sim.field ? evaluatePassHeuristic(pseudo, seat) : -99999;

  // 高速・妥当なロールアウト方針（上位手から少しだけランダム性を混ぜる）
  let best = null;
  let bestScore = -Infinity;
  let second = null;
  let secondScore = -Infinity;

  for (const m of legal) {
    const sc = evaluatePlayHeuristic(m, pseudo, seat, { tactical: true });
    if (sc > bestScore) {
      second = best;
      secondScore = bestScore;
      best = m;
      bestScore = sc;
    } else if (sc > secondScore) {
      second = m;
      secondScore = sc;
    }
  }

  if (sim.field && passScore > bestScore + 15) return { isPass: true };
  if (second && bestScore - secondScore < 45 && rng() < 0.25) return second;
  return best;
}

function simulatePlayout(sim, mySeat, maxPlies, rng) {
  let ply = 0;
  while (ply < maxPlies && countActivePlayers(sim) > 1 && sim.ranks[mySeat] == null) {
    if (sim.turnSeat < 0) break;
    const mv = pickRolloutMove(sim, rng);
    applySimAction(sim, mv);
    ply += 1;
  }
  return evaluateSimForSeat(sim, mySeat);
}

/**
 * 自分の手札だけを使って「即上がり」や「8切り・スペ3返し→確定非反則上がり」を判定する。
 * 100%公平。
 */
function findGuaranteedWinMove(legalPlays, obs) {
  const isReversed = isEffectivelyReversed(obs);
  const rules = obs.rules;

  // 1) 即上がり（非反則）
  for (const m of legalPlays) {
    const rem = removeCardsFromHand(obs.myHand, m.cards);
    if (rem.length === 0) {
      const fx = detectCardEffects(m.hand, m.isSpade3Return, rules);
      const foul = checkFoulFinish(m.hand, fx, isReversed, rules);
      if (!foul.isFoul) return { move: m, reason: '即上がり（非反則）' };
    }
  }

  // 2) 8切り・スペ3返しで場流し→残り手札すべてで1回上がり可能（確定2手詰め）
  for (const m of legalPlays) {
    const fx = detectCardEffects(m.hand, m.isSpade3Return, rules);
    if (!fx.triggersEightCut && !fx.triggersSpade3Return) continue;
    const rem = removeCardsFromHand(obs.myHand, m.cards);
    if (rem.length === 0 || rem.length > 5) continue;
    const nextCtx = {
      isRevolution: fx.triggersRevolution ? !obs.isRevolution : Boolean(obs.isRevolution),
      is11Back: false,
    };
    const nextMoves = generateLegalPlays(rem, null, { type: BIND_TYPES.NONE, suits: [], expectedRank: null }, rules, nextCtx);
    for (const nm of nextMoves) {
      if (nm.cards.length !== rem.length) continue;
      const fx2 = detectCardEffects(nm.hand, nm.isSpade3Return, rules);
      const foul2 = checkFoulFinish(nm.hand, fx2, nextCtx.isRevolution, rules);
      if (!foul2.isFoul) return { move: m, reason: '場流しからの確定2手上がり' };
    }
  }

  return null;
}

function buildDecisionResult(candidate, difficulty, reasonJa, stats = {}) {
  if (!candidate || candidate.isPass) {
    return {
      kind: 'PASS',
      cards: [],
      preferredStartRank: null,
      difficulty,
      reasonJa,
      stats,
    };
  }
  return {
    kind: 'PLAY',
    cards: candidate.cards.slice(),
    preferredStartRank: candidate.preferredStartRank ?? null,
    difficulty,
    reasonJa,
    stats,
  };
}

/**
 * Lv3〜Lv9（Normal〜God Mode）のメイン思考エントリーポイント。
 * obs（公開情報のみ）を受け取り、統一された行動オブジェクトを返す。
 */
export function chooseAdvancedAction(obs, difficultyId = 'Normal', options = {}) {
  const startTime = nowMs();
  const profile = getAdvancedProfile(difficultyId) ?? ADVANCED_AI_PROFILES[0];
  const mySeat = getActorSeatFromObs(obs);

  // 1) カード交換フェーズ
  if (obs.phase === GAME_PHASES.EXCHANGING) {
    const task = obs.exchangeInfo?.myRequiredTask;
    if (!task) return null;
    const cards = chooseExchangeCards(obs.myHand, task.count, obs);
    return {
      kind: 'EXCHANGE',
      cards,
      preferredStartRank: null,
      difficulty: profile.id,
      reasonJa: `残手数と強さ評価から返却札${task.count}枚を選択`,
      stats: { elapsedMs: Math.round(nowMs() - startTime) },
    };
  }

  // 2) 7渡し・10捨てフェーズ
  if (obs.phase === GAME_PHASES.WAITING_PENDING) {
    const p = obs.pendingAction;
    if (!p?.canAct) return null;
    const cards = p.type === PENDING_TYPES.SEVEN_PASS
      ? chooseSevenPassCards(obs.myHand, p.requiredCount, obs)
      : chooseTenDiscardCards(obs.myHand, p.requiredCount, obs);
    return {
      kind: 'PENDING',
      cards,
      preferredStartRank: null,
      difficulty: profile.id,
      reasonJa: p.type === PENDING_TYPES.SEVEN_PASS ? '不要札を選んで7渡し' : '不要札を選んで10捨て',
      stats: { elapsedMs: Math.round(nowMs() - startTime) },
    };
  }

  if (obs.phase !== GAME_PHASES.PLAYING) return null;

  const ctx = { isRevolution: Boolean(obs.isRevolution), is11Back: Boolean(obs.is11Back) };
  const legalPlays = generateLegalPlays(obs.myHand, obs.field, obs.bindState, obs.rules, ctx);

  if (legalPlays.length === 0) {
    return buildDecisionResult({ isPass: true }, profile.id, '出せる合法手なし', {
      candidates: 0,
      simulations: 0,
      elapsedMs: Math.round(nowMs() - startTime),
    });
  }

  // 3) 確定勝ち（即上がり／確定2手詰め）は全レベルで優先（Hard以上は2手詰めも）
  if (profile.level >= 4) {
    const forced = findGuaranteedWinMove(legalPlays, obs);
    if (forced) {
      return buildDecisionResult(forced.move, profile.id, forced.reason, {
        candidates: legalPlays.length,
        simulations: 0,
        elapsedMs: Math.round(nowMs() - startTime),
      });
    }
  } else {
    for (const m of legalPlays) {
      if (m.cards.length === obs.myHand.length) {
        const fx = detectCardEffects(m.hand, m.isSpade3Return, obs.rules);
        const foul = checkFoulFinish(m.hand, fx, isEffectivelyReversed(obs), obs.rules);
        if (!foul.isFoul) {
          return buildDecisionResult(m, profile.id, '即上がり', { candidates: legalPlays.length });
        }
      }
    }
  }

  // 4) 全候補にヒューリスティック点を付与
  const tactical = profile.mode !== 'heuristic_basic';
  const scored = legalPlays.map((m) => ({
    candidate: m,
    score: evaluatePlayHeuristic(m, obs, mySeat, { tactical }),
  }));
  scored.sort((a, b) => b.score - a.score);

  const passScore = obs.field ? evaluatePassHeuristic(obs, mySeat) : -99999;

  // Normal / Hard（探索なし）
  if (profile.mode === 'heuristic_basic' || profile.mode === 'heuristic_tactical') {
    if (obs.field && passScore > scored[0].score) {
      return buildDecisionResult({ isPass: true }, profile.id, '強札温存のためパス', {
        candidates: legalPlays.length + 1,
        bestScore: Math.round(passScore),
        elapsedMs: Math.round(nowMs() - startTime),
      });
    }
    return buildDecisionResult(scored[0].candidate, profile.id, tactical ? '戦術評価スコア最上位' : '残手数最小化', {
      candidates: legalPlays.length + (obs.field ? 1 : 0),
      bestScore: Math.round(scored[0].score),
      elapsedMs: Math.round(nowMs() - startTime),
    });
  }

  // 5) 探索対象候補を絞り込み（PASSも正式候補に入れる）
  const topPool = scored.slice(0, profile.maxCandidates).map((x) => ({
    ...x.candidate,
    isPass: false,
    prior: x.score,
  }));
  if (obs.field) {
    topPool.push({ isPass: true, cards: [], prior: passScore });
  }

  if (topPool.length === 1) {
    return buildDecisionResult(topPool[0], profile.id, '唯一の有力候補', {
      candidates: 1,
      simulations: 0,
      elapsedMs: Math.round(nowMs() - startTime),
    });
  }

  const rng = createSeededRng(options.seed ?? ((Date.now() ^ ((obs.turnNumber ?? 0) * 2654435761)) >>> 0));
  const statsArr = topPool.map(() => ({ n: 0, sum: 0 }));
  const deadline = startTime + profile.budgetMs;
  let totalSims = 0;

  // 6) Expert / Master / Grandmaster: 固定ワールド×全候補評価
  if (profile.mode === 'lookahead' || profile.mode === 'rollout') {
    const worlds = profile.worlds;
    for (let w = 0; w < worlds; w += 1) {
      if (nowMs() >= deadline && w >= 2) break;
      const sampledHands = sampleOpponentHands(obs, rng);
      for (let i = 0; i < topPool.length; i += 1) {
        if (nowMs() >= deadline && w >= 1) break;
        const sim = makeSimState(obs, sampledHands, mySeat);
        applySimAction(sim, topPool[i]);
        const r = simulatePlayout(sim, mySeat, profile.maxPlies, rng);
        statsArr[i].n += 1;
        statsArr[i].sum += r;
        totalSims += 1;
      }
    }
  } else {
    // 7) Legend / God Mode: マルチワールドIS-MCTS風（UCB1で有望手にシミュレーション集中）
    const explorationC = profile.mode === 'ismcts_exact' ? 0.55 : 0.72;
    const minOpp = getMinOpponentCount(obs.playerMeta, mySeat);
    const maxBudget = minOpp <= 2 ? profile.budgetMs * 1.15 : profile.budgetMs;
    const hardDeadline = startTime + maxBudget;
    const maxTotalSims = Math.max(topPool.length * 4, profile.worlds * Math.min(8, topPool.length));

    // 初回1周は全候補を必ず1回評価
    for (let i = 0; i < topPool.length && nowMs() < hardDeadline; i += 1) {
      const sampledHands = sampleOpponentHands(obs, rng);
      const sim = makeSimState(obs, sampledHands, mySeat);
      applySimAction(sim, topPool[i]);
      const r = simulatePlayout(sim, mySeat, profile.maxPlies, rng);
      statsArr[i].n += 1;
      statsArr[i].sum += r;
      totalSims += 1;
    }

    while (totalSims < maxTotalSims && nowMs() < hardDeadline) {
      let pickIdx = 0;
      let bestUcb = -Infinity;
      const logT = Math.log(Math.max(2, totalSims));
      for (let i = 0; i < topPool.length; i += 1) {
        const st = statsArr[i];
        const avg = st.n > 0 ? st.sum / st.n : 0;
        const ucb = avg + explorationC * Math.sqrt(logT / Math.max(1, st.n));
        if (ucb > bestUcb) {
          bestUcb = ucb;
          pickIdx = i;
        }
      }
      const sampledHands = sampleOpponentHands(obs, rng);
      const sim = makeSimState(obs, sampledHands, mySeat);
      applySimAction(sim, topPool[pickIdx]);
      const r = simulatePlayout(sim, mySeat, profile.maxPlies, rng);
      statsArr[pickIdx].n += 1;
      statsArr[pickIdx].sum += r;
      totalSims += 1;
    }
  }

  // 8) 最終選択（期待報酬ベース＋極僅かなヒューリスティック同点補正）
  let bestIdx = 0;
  let bestMetric = -Infinity;
  for (let i = 0; i < topPool.length; i += 1) {
    const st = statsArr[i];
    if (st.n === 0) continue;
    const mean = st.sum / st.n;
    const priorTie = Math.tanh(topPool[i].prior / 600) * 0.04;
    const metric = mean + priorTie;
    if (metric > bestMetric) {
      bestMetric = metric;
      bestIdx = i;
    }
  }

  const chosen = topPool[bestIdx];
  const winEstimate = statsArr[bestIdx].n > 0 ? statsArr[bestIdx].sum / statsArr[bestIdx].n : 0;
  const elapsedMs = Math.round(nowMs() - startTime);
  const label = chosen.isPass ? '温存パスが最有利' : `期待値 ${(winEstimate * 100).toFixed(0)}%（${totalSims}回探索）`;

  return buildDecisionResult(chosen, profile.id, label, {
    candidates: topPool.length,
    simulations: totalSims,
    bestScore: Number(winEstimate.toFixed(3)),
    elapsedMs,
  });
}
