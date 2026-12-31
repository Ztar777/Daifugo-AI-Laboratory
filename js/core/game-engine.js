import {
  GAME_PHASES,
  PENDING_TYPES,
  isEffectiveReversed,
} from './constants.js';
import { createRng } from './rng.js';
import {
  createAndDeal,
  pickStrongestCards,
  removeCardsFromHand,
  sortHand,
  verifyDeckIntegrity,
} from './deck-manager.js';
import { enumerateLegalPlays, validatePlay } from './hand-validator.js';
import {
  PLAYER_STATUS,
  cloneState,
  createInitialRoundState,
  createSessionState,
  getActiveSeats,
  getSeatRankMap,
} from './game-state.js';
import { buildPlayerObservation } from './observation-builder.js';
import {
  assignRoundClasses,
  buildExchangeTasks,
  checkFoulFinish,
  checkMiyakoOchi,
  createEmptyBindState,
  detectCardEffects,
  determineRoundStarter,
  evaluateBindTransition,
} from '../rules/rule-engine.js';

function failure(state, code, message) {
  return { ok: false, code, message, state, events: [] };
}

function getNextActiveSeat(state, fromSeat, direction = state.direction, steps = 1) {
  if (steps <= 0) return fromSeat;
  const count = state.playerCount;
  let seat = fromSeat;
  let moved = 0;
  const maxIterations = count * (steps + 2);

  for (let i = 0; i < maxIterations; i += 1) {
    seat = (seat + direction + count) % count;
    if (state.playerStatuses[seat] === PLAYER_STATUS.ACTIVE) {
      moved += 1;
      if (moved === steps) return seat;
    }
    if (i > count && moved === 0) return null;
  }
  return null;
}

function sortAllHands(state) {
  const isReversed = isEffectiveReversed(state.rules, state.isRevolution, state.is11Back);
  for (let seat = 0; seat < state.playerCount; seat += 1) {
    state.hands[seat] = sortHand(state.hands[seat], { isReversed });
  }
}

function fieldToCompactSummary(field) {
  if (!field) return null;
  return {
    type: field.type,
    count: field.count,
    cards: field.cards.slice(),
    strength: field.strength,
    owner: field.owner,
    suits: field.suits.slice(),
    baseRank: field.baseRank,
    startRank: field.startRank,
    endRank: field.endRank,
    isPureJoker: field.isPureJoker,
  };
}

function recordDetailedAction(state, entry) {
  if (!state.recordDetailedLog) return;
  state.actionLog.push(entry);
}

function resetField(state, reason, events) {
  const wasReversed = isEffectiveReversed(state.rules, state.isRevolution, state.is11Back);
  state.field = null;
  state.is11Back = false;
  state.bindState = createEmptyBindState();
  state.consecutivePasses = 0;
  const nowReversed = isEffectiveReversed(state.rules, state.isRevolution, state.is11Back);
  if (wasReversed !== nowReversed) {
    sortAllHands(state);
  }
  const ev = { type: 'FIELD_RESET', reason, turnNumber: state.turnNumber };
  events.push(ev);
  state.playedHistory.push(ev);
}

function finalizeRound(state, events) {
  const remaining = getActiveSeats(state);
  for (const seat of remaining) {
    state.playerStatuses[seat] = PLAYER_STATUS.FINISHED;
    state.winOrder.push(seat);
  }

  const finalRanks = getSeatRankMap(state);
  state.currentRanks = finalRanks.slice();
  state.finalRanks = finalRanks.slice();
  const nextClasses = assignRoundClasses(finalRanks, state.playerCount);
  state.roundClasses = nextClasses.slice();
  state.prevClasses = nextClasses.slice();

  for (let seat = 0; seat < state.playerCount; seat += 1) {
    const rank = finalRanks[seat];
    const sb = state.scoreboard[seat];
    sb.roundsPlayed += 1;
    if (rank === 1) sb.wins += 1;
    sb.rankCounts[rank] = (sb.rankCounts[rank] ?? 0) + 1;
    sb.totalRank += rank;
    if (state.playerStatuses[seat] === PLAYER_STATUS.FOUL) sb.foulCount += 1;
    if (state.playerStatuses[seat] === PLAYER_STATUS.MIYAKO_OCHI) sb.miyakoOchiCount += 1;
  }

  const summary = {
    matchId: state.matchId,
    sessionId: state.sessionId,
    roundNumber: state.currentRound,
    roundSeed: state.roundSeed,
    ruleHash: state.ruleHash,
    finalRanks: finalRanks.slice(),
    classes: nextClasses.slice(),
    statuses: state.playerStatuses.slice(),
    turnCount: state.turnNumber,
    stats: state.roundStats.map((s) => ({ ...s, foulReasons: s.foulReasons.slice() })),
    endedAt: Date.now(),
  };

  state.roundHistory.push(summary);
  state.pendingQueue = [];
  state.postPending = null;
  state.field = null;
  state.is11Back = false;
  state.bindState = createEmptyBindState();

  const isSessionComplete =
    state.roundsPerSession > 0 && state.currentRound >= state.roundsPerSession;
  state.phase = isSessionComplete ? GAME_PHASES.SESSION_OVER : GAME_PHASES.ROUND_OVER;

  events.push({
    type: 'ROUND_OVER',
    roundNumber: state.currentRound,
    finalRanks: finalRanks.slice(),
    classes: nextClasses.slice(),
    statuses: state.playerStatuses.slice(),
  });

  if (isSessionComplete) {
    events.push({
      type: 'SESSION_OVER',
      roundsPlayed: state.currentRound,
    });
  }
}

function handleSeatFinish(state, seat, foulResult, events) {
  if (foulResult.isFoul) {
    state.playerStatuses[seat] = PLAYER_STATUS.FOUL;
    state.bottomOrder.push(seat);
    state.roundStats[seat].foulReasons.push(...foulResult.reasons);
    state.currentRanks = getSeatRankMap(state);

    const ev = {
      type: 'FOUL_FINISH',
      seat,
      reasons: foulResult.reasons.slice(),
      labels: foulResult.labels.slice(),
      rank: state.currentRanks[seat],
      turnNumber: state.turnNumber,
    };
    events.push(ev);
    state.playedHistory.push(ev);
    return;
  }

  state.playerStatuses[seat] = PLAYER_STATUS.FINISHED;
  state.winOrder.push(seat);
  state.currentRanks = getSeatRankMap(state);

  const finishEv = {
    type: 'FINISH',
    seat,
    rank: state.currentRanks[seat],
    turnNumber: state.turnNumber,
  };
  events.push(finishEv);
  state.playedHistory.push(finishEv);

  // 1位正常上がりで都落ち判定
  const miyakoSeat = checkMiyakoOchi(
    seat,
    state.prevClasses,
    state.winOrder,
    state.playerStatuses,
    state.rules
  );
  if (miyakoSeat !== null) {
    state.playerStatuses[miyakoSeat] = PLAYER_STATUS.MIYAKO_OCHI;
    state.bottomOrder.push(miyakoSeat);
    state.roundStats[miyakoSeat].miyakoOchi = true;
    const droppedCards = state.hands[miyakoSeat].slice();
    state.hands[miyakoSeat] = [];
    state.discardPile.push(...droppedCards);
    state.currentRanks = getSeatRankMap(state);

    const moEv = {
      type: 'MIYAKO_OCHI',
      seat: miyakoSeat,
      rank: state.currentRanks[miyakoSeat],
      droppedCount: droppedCards.length,
      turnNumber: state.turnNumber,
    };
    events.push(moEv);
    state.playedHistory.push(moEv);
  }
}

function advanceAfterPlay(state, seat, effects, events) {
  if (effects.triggersEightCut || effects.triggersSpade3Return) {
    const reason = effects.triggersSpade3Return ? 'SPADE3_RETURN' : 'EIGHT_CUT';
    resetField(state, reason, events);
    if (state.playerStatuses[seat] === PLAYER_STATUS.ACTIVE) {
      state.turnSeat = seat;
    } else {
      state.turnSeat = getNextActiveSeat(state, seat, state.direction, 1);
    }
    return;
  }

  const steps = 1 + (effects.fiveSkipCount ?? 0);
  if (effects.fiveSkipCount > 0) {
    events.push({
      type: 'FIVE_SKIP',
      seat,
      skipCount: effects.fiveSkipCount,
      turnNumber: state.turnNumber,
    });
  }

  const nextSeat = getNextActiveSeat(state, seat, state.direction, steps);
  if (nextSeat === null) {
    finalizeRound(state, events);
    return;
  }

  // 少人数終盤で5飛びが周回して本人へ戻った場合は場を流して再スタート
  if (nextSeat === seat && state.playerStatuses[seat] === PLAYER_STATUS.ACTIVE) {
    resetField(state, 'FIVE_SKIP_WRAP', events);
    state.turnSeat = seat;
    return;
  }

  state.turnSeat = nextSeat;
}

/**
 * 新規セッションを生成する。デフォルトで1ラウンド目まで開始する。
 */
export function createGameSession(options = {}) {
  const session = createSessionState(options);
  if (options.autoStartRound === false) {
    return { ok: true, state: session, events: [{ type: 'SESSION_CREATED' }] };
  }
  return startNextRound(session, { seed: options.seed });
}

/**
 * 次のラウンドを開始し、配布・整合性検証・自動献上（2戦目以降）を行う。
 */
export function startNextRound(state, options = {}) {
  if (state.phase !== GAME_PHASES.IDLE && state.phase !== GAME_PHASES.ROUND_OVER) {
    return failure(state, 'INVALID_PHASE', 'この状態からは新しいラウンドを開始できません。');
  }

  const nextRoundNumber = state.currentRound + 1;
  const rng =
    options.seed !== undefined && options.seed !== null
      ? createRng(options.seed)
      : state.rngState !== null
        ? (() => {
            const r = createRng(1);
            r.setState(state.rngState);
            return r;
          })()
        : createRng(state.roundSeed);

  const dealResult = createAndDeal({
    rng,
    playerCount: state.playerCount,
    jokerCount: state.rules.joker.count,
    startSeat: 0,
    sort: true,
    isReversed: false,
  });

  const integrity = verifyDeckIntegrity(dealResult.hands, state.rules.joker.count);
  if (!integrity.valid) {
    throw new Error(`Deck integrity check failed: ${JSON.stringify(integrity)}`);
  }

  const isFirstRound = nextRoundNumber === 1;
  const exchangeTasks = isFirstRound
    ? []
    : buildExchangeTasks(state.prevClasses, state.rules, state.playerCount);

  const starterSeat = determineRoundStarter(
    dealResult.hands,
    state.prevClasses,
    state.rules,
    isFirstRound
  );

  const next = createInitialRoundState(
    state,
    nextRoundNumber,
    dealResult,
    rng.getState(),
    starterSeat,
    exchangeTasks
  );

  const events = [
    {
      type: 'ROUND_STARTED',
      roundNumber: nextRoundNumber,
      starterSeat,
      exchangeRequired: exchangeTasks.some((t) => t.mode === 'CHOOSE'),
    },
  ];

  // 下位階級→上位階級の最強札自動献上を先に完了させる
  for (const task of next.exchangeTasks) {
    if (task.mode !== 'AUTO_STRONGEST') continue;
    const given = pickStrongestCards(
      next.hands[task.fromSeat],
      task.count,
      false,
      next.rules.exchange.jokerAlwaysStrongest
    );
    next.hands[task.fromSeat] = removeCardsFromHand(next.hands[task.fromSeat], given);
    next.hands[task.toSeat].push(...given);
    task.cards = given.slice();
    task.completed = true;

    next.privateTransfers[task.fromSeat].push({
      type: 'EXCHANGE_OUT',
      toSeat: task.toSeat,
      cards: given.slice(),
    });
    next.privateTransfers[task.toSeat].push({
      type: 'EXCHANGE_IN',
      fromSeat: task.fromSeat,
      cards: given.slice(),
    });
    events.push({
      type: 'EXCHANGE_AUTO',
      fromSeat: task.fromSeat,
      toSeat: task.toSeat,
      count: given.length,
    });
  }

  sortAllHands(next);

  const hasChooseTask = next.exchangeTasks.some((t) => !t.completed);
  if (!hasChooseTask && next.phase === GAME_PHASES.EXCHANGING) {
    next.phase = GAME_PHASES.PLAYING;
  }

  return { ok: true, state: next, events };
}

/**
 * 2戦目以降のカード交換（大富豪→大貧民、富豪→貧民の返却カード選択）を確定する。
 */
export function submitExchange(state, seat, selectedCards) {
  if (state.phase !== GAME_PHASES.EXCHANGING) {
    return failure(state, 'INVALID_PHASE', '現在はカード交換フェーズではありません。');
  }
  const taskIndex = state.exchangeTasks.findIndex(
    (t) => !t.completed && t.mode === 'CHOOSE' && t.fromSeat === seat
  );
  if (taskIndex === -1) {
    return failure(state, 'NO_EXCHANGE_REQUIRED', 'このプレイヤーのカード交換は必要ありません。');
  }

  const task = state.exchangeTasks[taskIndex];
  const expectedCount = Math.min(task.count, state.hands[seat].length);
  if (!Array.isArray(selectedCards) || selectedCards.length !== expectedCount) {
    return failure(
      state,
      'INVALID_EXCHANGE_COUNT',
      `交換するカードをちょうど ${expectedCount} 枚選んでください。`
    );
  }
  if (new Set(selectedCards).size !== selectedCards.length) {
    return failure(state, 'DUPLICATE_CARDS', '同じカードが重複しています。');
  }
  for (const cardId of selectedCards) {
    if (!state.hands[seat].includes(cardId)) {
      return failure(state, 'CARDS_NOT_IN_HAND', '手札にないカードが含まれています。');
    }
  }

  const next = cloneState(state);
  const nextTask = next.exchangeTasks[taskIndex];
  next.hands[seat] = removeCardsFromHand(next.hands[seat], selectedCards);
  next.hands[nextTask.toSeat].push(...selectedCards);
  nextTask.cards = selectedCards.slice();
  nextTask.completed = true;

  next.privateTransfers[seat].push({
    type: 'EXCHANGE_OUT',
    toSeat: nextTask.toSeat,
    cards: selectedCards.slice(),
  });
  next.privateTransfers[nextTask.toSeat].push({
    type: 'EXCHANGE_IN',
    fromSeat: seat,
    cards: selectedCards.slice(),
  });

  sortAllHands(next);

  const events = [
    {
      type: 'EXCHANGE_SUBMITTED',
      fromSeat: seat,
      toSeat: nextTask.toSeat,
      count: selectedCards.length,
    },
  ];
  next.playedHistory.push({
    type: 'EXCHANGE',
    fromSeat: seat,
    toSeat: nextTask.toSeat,
    count: selectedCards.length,
  });

  if (next.exchangeTasks.every((t) => t.completed)) {
    next.phase = GAME_PHASES.PLAYING;
    if (next.rules.session.subsequentRoundStarter === 'DIAMOND_3') {
      next.turnSeat = determineRoundStarter(next.hands, next.prevClasses, next.rules, false);
    }
    events.push({ type: 'EXCHANGE_COMPLETE', turnSeat: next.turnSeat });
  }

  return { ok: true, state: next, events };
}

/**
 * カードを場に出すコマンドを実行する。
 */
export function playCards(state, seat, selectedCards, options = {}) {
  if (state.phase !== GAME_PHASES.PLAYING) {
    return failure(state, 'INVALID_PHASE', '現在はカードを出せない状態です。');
  }
  if (state.turnSeat !== seat) {
    return failure(state, 'NOT_YOUR_TURN', 'あなたの手番ではありません。');
  }
  if (state.playerStatuses[seat] !== PLAYER_STATUS.ACTIVE) {
    return failure(state, 'PLAYER_INACTIVE', 'すでに対局を終えています。');
  }

  const prevIsReversed = isEffectiveReversed(state.rules, state.isRevolution, state.is11Back);
  const validation = validatePlay(
    selectedCards,
    state.hands[seat],
    state.field,
    state.bindState,
    state.rules,
    {
      isRevolution: state.isRevolution,
      is11Back: state.is11Back,
      preferredStartRank: options.preferredStartRank,
    }
  );
  if (!validation.ok) {
    return failure(state, validation.code, validation.message);
  }

  const hand = validation.hand;
  const next = cloneState(state);
  const prevField = next.field;
  const prevHandCounts = next.hands.map((h) => h.length);
  const bindBefore = { ...next.bindState, suits: next.bindState.suits.slice() };
  const effects = detectCardEffects(hand, validation.isSpade3Return, next.rules);

  next.turnNumber += 1;
  next.hands[seat] = removeCardsFromHand(next.hands[seat], hand.cards);
  next.discardPile.push(...hand.cards);
  next.lastPlaySeat = seat;
  next.consecutivePasses = 0;
  next.field = { ...hand, owner: seat };

  const stat = next.roundStats[seat];
  stat.plays += 1;
  stat.cardsPlayed += hand.count;

  const events = [];

  if (effects.triggersRevolution) {
    next.isRevolution = !next.isRevolution;
    stat.revolutions += 1;
    events.push({ type: 'REVOLUTION', seat, active: next.isRevolution, turnNumber: next.turnNumber });
  }
  if (effects.triggersElevenBack) {
    next.is11Back = true;
    stat.elevenBacks += 1;
    events.push({ type: 'ELEVEN_BACK', seat, active: true, turnNumber: next.turnNumber });
  }
  if (effects.triggersNineReverse) {
    next.direction *= -1;
    stat.nineReverses += effects.nineReverseFlips;
    events.push({
      type: 'NINE_REVERSE',
      seat,
      direction: next.direction,
      turnNumber: next.turnNumber,
    });
  }
  if (effects.triggersEightCut) stat.eightCuts += 1;
  if (effects.triggersSpade3Return) stat.spade3Returns += 1;
  if (effects.fiveSkipCount > 0) stat.fiveSkips += effects.fiveSkipCount;

  const nextIsReversed = isEffectiveReversed(next.rules, next.isRevolution, next.is11Back);
  const nextBind = evaluateBindTransition(
    prevField,
    hand,
    next.bindState,
    next.rules,
    prevIsReversed,
    nextIsReversed
  );
  const bindChanged =
    nextBind.type !== bindBefore.type || nextBind.expectedRank !== bindBefore.expectedRank;
  next.bindState = nextBind;

  sortAllHands(next);

  const playEvent = {
    type: 'PLAY',
    seat,
    turnNumber: next.turnNumber,
    cards: hand.cards.slice(),
    handType: hand.type,
    strength: hand.strength,
    suits: hand.suits.slice(),
    isPureJoker: hand.isPureJoker,
    isSpade3Return: effects.triggersSpade3Return,
    effects: { ...effects },
    bindType: next.bindState.type,
    isReversed: nextIsReversed,
  };
  events.unshift(playEvent);
  next.playedHistory.push(playEvent);

  if (bindChanged && nextBind.type !== 'NONE') {
    events.push({
      type: 'BIND',
      seat,
      bindType: nextBind.type,
      suits: nextBind.suits.slice(),
      expectedRank: nextBind.expectedRank,
      turnNumber: next.turnNumber,
    });
  }
  if (effects.triggersSpade3Return) {
    events.push({ type: 'SPADE3_RETURN', seat, turnNumber: next.turnNumber });
  }
  if (effects.triggersEightCut) {
    events.push({ type: 'EIGHT_CUT', seat, turnNumber: next.turnNumber });
  }

  recordDetailedAction(next, {
    type: 'PLAY',
    seat,
    turnNumber: next.turnNumber,
    cards: hand.cards.slice(),
    handType: hand.type,
    strength: hand.strength,
    fieldBefore: fieldToCompactSummary(prevField),
    bindBefore,
    isReversedBefore: prevIsReversed,
    handCountsBefore: prevHandCounts,
    effects: { ...effects },
  });

  // 上がり・反則上がり判定
  if (next.hands[seat].length === 0) {
    const foulResult = checkFoulFinish(hand, effects, prevIsReversed, next.rules);
    handleSeatFinish(next, seat, foulResult, events);

    if (getActiveSeats(next).length <= 1) {
      finalizeRound(next, events);
      return { ok: true, state: next, events };
    }

    advanceAfterPlay(next, seat, effects, events);
    return { ok: true, state: next, events };
  }

  // 7渡し / 10捨て の追加選択待ちキュー
  const queue = [];
  if (effects.sevenPassCount > 0) {
    const targetSeat = getNextActiveSeat(next, seat, next.direction, 1);
    const requiredCount = Math.min(effects.sevenPassCount, next.hands[seat].length);
    if (targetSeat !== null && targetSeat !== seat && requiredCount > 0) {
      queue.push({
        type: PENDING_TYPES.SEVEN_PASS,
        seat,
        targetSeat,
        requiredCount,
      });
    }
  }
  if (effects.tenDiscardCount > 0) {
    const requiredCount = Math.min(effects.tenDiscardCount, next.hands[seat].length);
    if (requiredCount > 0) {
      queue.push({
        type: PENDING_TYPES.TEN_DISCARD,
        seat,
        targetSeat: null,
        requiredCount,
      });
    }
  }

  if (queue.length > 0) {
    next.pendingQueue = queue;
    next.postPending = {
      playSeat: seat,
      triggersEightCut: effects.triggersEightCut,
      triggersSpade3Return: effects.triggersSpade3Return,
      fiveSkipCount: effects.fiveSkipCount,
    };
    next.phase = GAME_PHASES.WAITING_PENDING;
    events.push({
      type: 'PENDING_REQUIRED',
      pending: { ...queue[0] },
      turnNumber: next.turnNumber,
    });
    return { ok: true, state: next, events };
  }

  advanceAfterPlay(next, seat, effects, events);
  return { ok: true, state: next, events };
}

/**
 * 7渡し・10捨ての追加カード選択を確定する。
 */
export function resolvePendingAction(state, seat, selectedCards) {
  if (state.phase !== GAME_PHASES.WAITING_PENDING || state.pendingQueue.length === 0) {
    return failure(state, 'INVALID_PHASE', '現在は追加選択待ちではありません。');
  }
  const task = state.pendingQueue[0];
  if (task.seat !== seat) {
    return failure(state, 'NOT_YOUR_TURN', 'このプレイヤーの選択待ちではありません。');
  }

  const requiredCount = Math.min(task.requiredCount, state.hands[seat].length);
  if (!Array.isArray(selectedCards) || selectedCards.length !== requiredCount) {
    return failure(
      state,
      'INVALID_PENDING_COUNT',
      `カードをちょうど ${requiredCount} 枚選んでください。`
    );
  }
  if (new Set(selectedCards).size !== selectedCards.length) {
    return failure(state, 'DUPLICATE_CARDS', '同じカードが重複しています。');
  }
  for (const cardId of selectedCards) {
    if (!state.hands[seat].includes(cardId)) {
      return failure(state, 'CARDS_NOT_IN_HAND', '手札にないカードが含まれています。');
    }
  }

  const next = cloneState(state);
  const events = [];
  next.pendingQueue.shift();

  if (task.type === PENDING_TYPES.SEVEN_PASS) {
    let targetSeat = task.targetSeat;
    if (next.playerStatuses[targetSeat] !== PLAYER_STATUS.ACTIVE) {
      targetSeat = getNextActiveSeat(next, seat, next.direction, 1);
    }
    next.hands[seat] = removeCardsFromHand(next.hands[seat], selectedCards);
    if (targetSeat !== null && targetSeat !== seat) {
      next.hands[targetSeat].push(...selectedCards);
      next.privateTransfers[seat].push({
        type: 'SEVEN_PASS_OUT',
        toSeat: targetSeat,
        cards: selectedCards.slice(),
        turnNumber: next.turnNumber,
      });
      next.privateTransfers[targetSeat].push({
        type: 'SEVEN_PASS_IN',
        fromSeat: seat,
        cards: selectedCards.slice(),
        turnNumber: next.turnNumber,
      });
    } else {
      next.discardPile.push(...selectedCards);
    }
    next.roundStats[seat].sevenPasses += selectedCards.length;

    const publicEv = {
      type: 'SEVEN_PASS',
      seat,
      targetSeat,
      count: selectedCards.length,
      turnNumber: next.turnNumber,
    };
    events.push(publicEv);
    next.playedHistory.push(publicEv);
  } else if (task.type === PENDING_TYPES.TEN_DISCARD) {
    next.hands[seat] = removeCardsFromHand(next.hands[seat], selectedCards);
    next.discardPile.push(...selectedCards);
    next.roundStats[seat].tenDiscards += selectedCards.length;

    const publicEv = {
      type: 'TEN_DISCARD',
      seat,
      count: selectedCards.length,
      cards: selectedCards.slice(),
      turnNumber: next.turnNumber,
    };
    events.push(publicEv);
    next.playedHistory.push(publicEv);
  }

  sortAllHands(next);

  // 残りの追加選択タスクの枚数を再調整（手札不足分はスキップ）
  while (next.pendingQueue.length > 0) {
    const upcoming = next.pendingQueue[0];
    const adjustedCount = Math.min(upcoming.requiredCount, next.hands[upcoming.seat].length);
    if (adjustedCount <= 0) {
      next.pendingQueue.shift();
    } else {
      upcoming.requiredCount = adjustedCount;
      break;
    }
  }

  if (next.pendingQueue.length > 0) {
    events.push({
      type: 'PENDING_REQUIRED',
      pending: { ...next.pendingQueue[0] },
      turnNumber: next.turnNumber,
    });
    return { ok: true, state: next, events };
  }

  const postPending = next.postPending ?? {
    playSeat: seat,
    triggersEightCut: false,
    triggersSpade3Return: false,
    fiveSkipCount: 0,
  };
  next.postPending = null;
  next.phase = GAME_PHASES.PLAYING;

  // 7渡し / 10捨ての結果、手札が0枚になったら正常上がり
  if (next.hands[seat].length === 0) {
    handleSeatFinish(next, seat, { isFoul: false, reasons: [], labels: [] }, events);
    if (getActiveSeats(next).length <= 1) {
      finalizeRound(next, events);
      return { ok: true, state: next, events };
    }
  }

  advanceAfterPlay(next, postPending.playSeat, postPending, events);
  return { ok: true, state: next, events };
}

/**
 * パスを実行し、全員パス条件を満たしていれば場を流す。
 */
export function passTurn(state, seat) {
  if (state.phase !== GAME_PHASES.PLAYING) {
    return failure(state, 'INVALID_PHASE', '現在はパスできない状態です。');
  }
  if (state.turnSeat !== seat) {
    return failure(state, 'NOT_YOUR_TURN', 'あなたの手番ではありません。');
  }
  if (state.playerStatuses[seat] !== PLAYER_STATUS.ACTIVE) {
    return failure(state, 'PLAYER_INACTIVE', 'すでに対局を終えています。');
  }
  if (!state.field) {
    return failure(state, 'CANNOT_PASS_ON_EMPTY_FIELD', '場が空のときはパスできません。');
  }

  const next = cloneState(state);
  const prevHandCounts = next.hands.map((h) => h.length);
  const isReversed = isEffectiveReversed(next.rules, next.isRevolution, next.is11Back);

  next.turnNumber += 1;
  next.consecutivePasses += 1;
  next.roundStats[seat].passes += 1;

  const passEv = {
    type: 'PASS',
    seat,
    turnNumber: next.turnNumber,
  };
  const events = [passEv];
  next.playedHistory.push(passEv);
  next.passHistory.push({
    seat,
    turnNumber: next.turnNumber,
    fieldType: next.field.type,
    fieldCount: next.field.count,
    fieldStrength: next.field.strength,
    fieldSuits: next.field.suits.slice(),
    bindType: next.bindState.type,
    isReversed,
  });

  recordDetailedAction(next, {
    type: 'PASS',
    seat,
    turnNumber: next.turnNumber,
    fieldBefore: fieldToCompactSummary(next.field),
    bindBefore: { ...next.bindState, suits: next.bindState.suits.slice() },
    isReversedBefore: isReversed,
    handCountsBefore: prevHandCounts,
  });

  const activeSeats = getActiveSeats(next);
  if (activeSeats.length <= 1) {
    finalizeRound(next, events);
    return { ok: true, state: next, events };
  }

  const nextSeat = getNextActiveSeat(next, seat, next.direction, 1);
  const ownerIsActive =
    next.lastPlaySeat !== null && next.playerStatuses[next.lastPlaySeat] === PLAYER_STATUS.ACTIVE;
  const shouldReset = ownerIsActive
    ? nextSeat === next.lastPlaySeat || next.consecutivePasses >= activeSeats.length - 1
    : next.consecutivePasses >= activeSeats.length;

  if (shouldReset) {
    resetField(next, 'ALL_PASS', events);
    next.turnSeat = ownerIsActive ? next.lastPlaySeat : nextSeat;
  } else {
    next.turnSeat = nextSeat;
  }

  return { ok: true, state: next, events };
}

/**
 * 指定座席の合法手・必要アクションを返す。
 */
export function getLegalActions(state, seat) {
  if (state.phase === GAME_PHASES.EXCHANGING) {
    const task = state.exchangeTasks.find(
      (t) => !t.completed && t.mode === 'CHOOSE' && t.fromSeat === seat
    );
    if (!task) return [];
    return [
      {
        type: 'EXCHANGE',
        seat,
        toSeat: task.toSeat,
        requiredCount: Math.min(task.count, state.hands[seat].length),
      },
    ];
  }

  if (state.phase === GAME_PHASES.WAITING_PENDING && state.pendingQueue.length > 0) {
    const pending = state.pendingQueue[0];
    if (pending.seat !== seat) return [];
    return [
      {
        type: pending.type,
        seat,
        targetSeat: pending.targetSeat ?? null,
        requiredCount: Math.min(pending.requiredCount, state.hands[seat].length),
      },
    ];
  }

  if (state.phase !== GAME_PHASES.PLAYING || state.turnSeat !== seat) {
    return [];
  }

  const plays = enumerateLegalPlays(
    state.hands[seat],
    state.field,
    state.bindState,
    state.rules,
    {
      isRevolution: state.isRevolution,
      is11Back: state.is11Back,
    }
  ).map((hand) => ({
    type: 'PLAY',
    cards: hand.cards.slice(),
    hand,
  }));

  if (state.field !== null) {
    plays.push({ type: 'PASS' });
  }
  return plays;
}

/**
 * 共通ディスパッチャー（自己対戦・自動テスト・UI操作の統一窓口）。
 */
export function applyAction(state, action) {
  if (!action || typeof action.type !== 'string') {
    return failure(state, 'INVALID_ACTION', '不正なアクションです。');
  }
  switch (action.type) {
    case 'PLAY':
      return playCards(state, action.seat, action.cards, {
        preferredStartRank: action.preferredStartRank,
      });
    case 'PASS':
      return passTurn(state, action.seat);
    case 'EXCHANGE':
      return submitExchange(state, action.seat, action.cards);
    case PENDING_TYPES.SEVEN_PASS:
    case PENDING_TYPES.TEN_DISCARD:
    case 'PENDING':
      return resolvePendingAction(state, action.seat, action.cards);
    default:
      return failure(state, 'UNKNOWN_ACTION', `未対応のアクションです: ${action.type}`);
  }
}

export function getObservation(state, viewerSeat) {
  return buildPlayerObservation(state, viewerSeat);
}
