import { chooseAiAction, getDifficultyInfo } from '../ai/ai-manager.js';
import {
  BIND_TYPES,
  CLASS_LABELS_JA,
  GAME_PHASES,
  HAND_TYPES,
  JOKER_ID,
  PENDING_TYPES,
  RANK_2,
  RANK_8,
  RANK_A,
  RANK_LABELS,
  SPADE_3_ID,
  SUITS,
  SUIT_SYMBOLS,
  formatCards,
  getRankIndex,
  getSuit,
  isJoker,
  makeCardId,
} from '../core/constants.js';
import { sortHand } from '../core/deck-manager.js';
import {
  applyAction,
  createGameSession,
  getObservation,
  passTurn,
  playCards,
  resolvePendingAction,
  startNextRound,
  submitExchange,
} from '../core/game-engine.js';
import { PLAYER_STATUS } from '../core/game-state.js';
import { validatePlay } from '../core/hand-validator.js';
import { checkFoulFinish, computeRuleHash, detectCardEffects } from '../rules/rule-engine.js';
import {
  createCardBackSvg,
  createCardSvg,
  formatResolvedJokerHint,
} from './components/card-svg.js';
import { getIconSvg } from './components/icons.js';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getActorSeat(state) {
  if (!state) return -1;
  if (state.phase === GAME_PHASES.PLAYING) return state.turnSeat;
  if (state.phase === GAME_PHASES.WAITING_PENDING && state.pendingQueue.length > 0) {
    return state.pendingQueue[0].seat;
  }
  if (state.phase === GAME_PHASES.EXCHANGING) {
    const task = state.exchangeTasks.find((t) => !t.completed && t.mode === 'CHOOSE');
    return task ? task.fromSeat : -1;
  }
  return -1;
}

function describeHandType(hand) {
  if (!hand) return '';
  if (hand.isPureJoker) return 'ジョーカー';
  if (hand.type === HAND_TYPES.SINGLE) {
    return `単体 ${SUIT_SYMBOLS[hand.suit]}${RANK_LABELS[hand.baseRank]}`;
  }
  if (hand.type === HAND_TYPES.GROUP) {
    return `${RANK_LABELS[hand.baseRank]} ×${hand.count}枚`;
  }
  if (hand.type === HAND_TYPES.STAIRCASE) {
    return `階段 ${SUIT_SYMBOLS[hand.suit]}${RANK_LABELS[hand.startRank]}〜${RANK_LABELS[hand.endRank]}`;
  }
  return '';
}

function describeStaircaseOption(interp) {
  const ranks = interp.resolvedCards.map((c) => RANK_LABELS[c.rankIndex]).join('-');
  return `${SUIT_SYMBOLS[interp.suit]} ${ranks}`;
}

export function createGameScreen({ rootEl, getConfig, onUpdatePrefs, onOpenSettings, showToast, onSessionChanged }) {
  let state = null;
  let bound = false;
  let isActiveView = false;
  let cpuTimerId = null;
  let bannerTimerId = null;
  let eventBanner = null;
  let selectedCards = new Set();
  let pendingInterpOptions = null;
  let resultModalHidden = false;
  let logOpen = false;
  let settingsDirty = false;
  let seatBubbles = ['', '', '', ''];
  let seatBubbleKind = ['', '', '', ''];
  let uiLog = [];
  let lastRoundMatchId = null;
  let seenPrivateCount = 0;

  function clearCpuTimer() {
    if (cpuTimerId !== null) {
      clearTimeout(cpuTimerId);
      cpuTimerId = null;
    }
  }

  function showEffectBanner(text, tone = 'primary') {
    eventBanner = { text, tone };
    if (bannerTimerId !== null) clearTimeout(bannerTimerId);
    bannerTimerId = setTimeout(() => {
      eventBanner = null;
      if (isActiveView) render();
    }, 1800);
  }

  function addLog(turnNumber, text) {
    uiLog.unshift({ turnNumber: turnNumber ?? 0, text });
    if (uiLog.length > 60) uiLog.length = 60;
  }

  function seatName(seat) {
    return state?.players?.[seat]?.name ?? `Seat ${seat}`;
  }

  function checkSettingsDirty() {
    if (!state) {
      settingsDirty = false;
      return;
    }
    const cfg = getConfig();
    const rulesChanged = computeRuleHash(cfg.rules) !== state.ruleHash;
    const cpuChanged = [0, 1, 2].some(
      (idx) => state.players[idx + 1]?.difficulty !== cfg.cpuDifficulties[idx]
    );
    const roundsChanged = cfg.rules.session.roundsPerSession !== state.roundsPerSession;
    settingsDirty = rulesChanged || cpuChanged || roundsChanged;
  }

  function syncPrivateNotifications(obs) {
    if (obs.matchId !== lastRoundMatchId) {
      lastRoundMatchId = obs.matchId;
      seenPrivateCount = 0;
    }
    const list = obs.myPrivateEvents ?? [];
    for (let i = seenPrivateCount; i < list.length; i += 1) {
      const ev = list[i];
      if (ev.type === 'EXCHANGE_IN') {
        const msg = `${seatName(ev.fromSeat)} から ${formatCards(ev.cards)} を受け取りました`;
        showToast(msg);
        addLog(0, `[交換] ${msg}`);
      } else if (ev.type === 'EXCHANGE_OUT') {
        const msg = `${seatName(ev.toSeat)} へ ${formatCards(ev.cards)} を献上しました`;
        addLog(0, `[交換] ${msg}`);
      } else if (ev.type === 'SEVEN_PASS_IN') {
        const msg = `${seatName(ev.fromSeat)} から7渡しで ${formatCards(ev.cards)} を受け取りました`;
        showToast(msg);
        addLog(ev.turnNumber, msg);
      } else if (ev.type === 'SEVEN_PASS_OUT') {
        addLog(ev.turnNumber, `あなたは ${seatName(ev.toSeat)} に7渡しで ${formatCards(ev.cards)} を渡しました`);
      }
    }
    seenPrivateCount = list.length;
  }

  function processEngineEvents(events) {
    for (const ev of events) {
      switch (ev.type) {
        case 'ROUND_STARTED':
          seatBubbles = ['', '', '', ''];
          seatBubbleKind = ['', '', '', ''];
          addLog(0, `=== 第 ${ev.roundNumber} 戦 開始（先手：${seatName(ev.starterSeat)}） ===`);
          break;
        case 'EXCHANGE_AUTO':
          addLog(0, `[交換] ${seatName(ev.fromSeat)} → ${seatName(ev.toSeat)}（最強札 ${ev.count}枚）`);
          break;
        case 'EXCHANGE_SUBMITTED':
          addLog(0, `[交換] ${seatName(ev.fromSeat)} → ${seatName(ev.toSeat)}（${ev.count}枚）`);
          break;
        case 'EXCHANGE_COMPLETE':
          showEffectBanner('交換完了・対局開始');
          addLog(0, `カード交換完了（先手：${seatName(ev.turnSeat)}）`);
          break;
        case 'PLAY': {
          const text = formatCards(ev.cards);
          seatBubbles[ev.seat] = text;
          seatBubbleKind[ev.seat] = 'active-play';
          addLog(ev.turnNumber, `${seatName(ev.seat)}：${text}`);
          break;
        }
        case 'PASS':
          seatBubbles[ev.seat] = 'パス';
          seatBubbleKind[ev.seat] = 'active-pass';
          addLog(ev.turnNumber, `${seatName(ev.seat)}：パス`);
          break;
        case 'REVOLUTION':
          showEffectBanner(ev.active ? '革命発生！' : '革命返し！', 'danger');
          addLog(ev.turnNumber, ev.active ? '革命が発生（強さ反転）' : '革命返し（通常強さへ復帰）');
          break;
        case 'ELEVEN_BACK':
          showEffectBanner('11バック！', 'warning');
          addLog(ev.turnNumber, '11バック発動（場が流れるまで反転）');
          break;
        case 'EIGHT_CUT':
          showEffectBanner('8切り！');
          addLog(ev.turnNumber, `${seatName(ev.seat)} が8切りで場を流しました`);
          break;
        case 'SPADE3_RETURN':
          showEffectBanner('スペ3返し！', 'danger');
          addLog(ev.turnNumber, `${seatName(ev.seat)} がスペ3返しを決めました`);
          break;
        case 'BIND': {
          const mark = ev.suits.map((s) => SUIT_SYMBOLS[s]).join('');
          const label =
            ev.bindType === BIND_TYPES.GEKI
              ? `激縛り：${mark}（次 ${RANK_LABELS[ev.expectedRank] ?? '?'}）`
              : `縛り：${mark}`;
          showEffectBanner(label, 'warning');
          addLog(ev.turnNumber, label);
          break;
        }
        case 'FIVE_SKIP':
          showEffectBanner(`5飛び（${ev.skipCount}人スキップ）`);
          addLog(ev.turnNumber, `${seatName(ev.seat)} の5飛び（${ev.skipCount}人スキップ）`);
          break;
        case 'NINE_REVERSE':
          showEffectBanner('9リバース！');
          addLog(ev.turnNumber, ev.direction === -1 ? '進行方向が逆回りになりました' : '進行方向が時計回りに戻りました');
          break;
        case 'SEVEN_PASS':
          addLog(ev.turnNumber, `${seatName(ev.seat)} が7渡し（${ev.count}枚）→ ${seatName(ev.targetSeat)}`);
          break;
        case 'TEN_DISCARD':
          addLog(ev.turnNumber, `${seatName(ev.seat)} が10捨て（${formatCards(ev.cards)}）`);
          break;
        case 'FIELD_RESET':
          seatBubbles = seatBubbles.map((b, i) => (state?.playerStatuses[i] === PLAYER_STATUS.ACTIVE ? '' : b));
          seatBubbleKind = seatBubbleKind.map((k, i) => (state?.playerStatuses[i] === PLAYER_STATUS.ACTIVE ? '' : k));
          if (ev.reason === 'ALL_PASS') addLog(ev.turnNumber, '全員パスにより場が流れました');
          break;
        case 'FINISH':
          seatBubbles[ev.seat] = `${ev.rank}位 上がり`;
          seatBubbleKind[ev.seat] = 'active-play';
          addLog(ev.turnNumber, `${seatName(ev.seat)} が ${ev.rank}位 で上がりました`);
          break;
        case 'FOUL_FINISH':
          showEffectBanner(`${seatName(ev.seat)} 反則上がり`, 'danger');
          seatBubbles[ev.seat] = `反則(${ev.rank}位)`;
          seatBubbleKind[ev.seat] = 'active-pass';
          addLog(ev.turnNumber, `${seatName(ev.seat)} が反則上がり（${ev.labels.join('・')}）→ ${ev.rank}位`);
          break;
        case 'MIYAKO_OCHI':
          showEffectBanner(`${seatName(ev.seat)} 都落ち！`, 'danger');
          seatBubbles[ev.seat] = `都落ち(${ev.rank}位)`;
          seatBubbleKind[ev.seat] = 'active-pass';
          addLog(ev.turnNumber, `${seatName(ev.seat)} が都落ち → ${ev.rank}位`);
          break;
        case 'ROUND_OVER':
          resultModalHidden = false;
          addLog(0, `=== 第 ${ev.roundNumber} 戦 終了 ===`);
          break;
        default:
          break;
      }
    }
  }

  function scheduleCpuTurnIfNeeded() {
    clearCpuTimer();
    if (!isActiveView || !state) return;
    if (
      state.phase !== GAME_PHASES.EXCHANGING &&
      state.phase !== GAME_PHASES.PLAYING &&
      state.phase !== GAME_PHASES.WAITING_PENDING
    ) {
      return;
    }

    const actorSeat = getActorSeat(state);
    if (actorSeat < 0 || state.players[actorSeat].isHuman) return;

    const cfg = getConfig();
    const delay = Math.max(120, cfg.uiPrefs.cpuDelayMs ?? 650);
    cpuTimerId = setTimeout(() => {
      cpuTimerId = null;
      if (!isActiveView || !state) return;
      const curActor = getActorSeat(state);
      if (curActor < 0 || state.players[curActor].isHuman) return;

      try {
        const obs = getObservation(state, curActor);
        const action = chooseAiAction(obs, {
          difficulty: state.players[curActor].difficulty,
          verifyFairness: true,
        });
        if (!action) return;
        const res = applyAction(state, action);
        if (!res.ok) {
          showToast(`CPUエラー：${res.message}`);
          return;
        }
        state = res.state;
        processEngineEvents(res.events);
        const humanObs = getObservation(state, 0);
        syncPrivateNotifications(humanObs);
        onSessionChanged();
        render();
        scheduleCpuTurnIfNeeded();
      } catch (err) {
        showToast(`CPU思考エラー：${err instanceof Error ? err.message : String(err)}`);
      }
    }, delay);
  }

  function startNewSession() {
    clearCpuTimer();
    const cfg = getConfig();
    const players = [
      { seat: 0, name: 'あなた', isHuman: true, difficulty: null },
      { seat: 1, name: 'CPU 1', isHuman: false, difficulty: cfg.cpuDifficulties[0] },
      { seat: 2, name: 'CPU 2', isHuman: false, difficulty: cfg.cpuDifficulties[1] },
      { seat: 3, name: 'CPU 3', isHuman: false, difficulty: cfg.cpuDifficulties[2] },
    ];
    const res = createGameSession({
      rules: cfg.rules,
      players,
      roundsPerSession: cfg.rules.session.roundsPerSession,
      recordDetailedLog: true,
    });
    if (!res.ok) {
      showToast(res.message);
      return;
    }
    state = res.state;
    selectedCards = new Set();
    pendingInterpOptions = null;
    resultModalHidden = false;
    settingsDirty = false;
    uiLog = [];
    lastRoundMatchId = null;
    seenPrivateCount = 0;
    processEngineEvents(res.events);
    syncPrivateNotifications(getObservation(state, 0));
    onSessionChanged();
    render();
    scheduleCpuTurnIfNeeded();
  }

  function handleNextRound() {
    if (!state || state.phase !== GAME_PHASES.ROUND_OVER) return;
    clearCpuTimer();
    const res = startNextRound(state);
    if (!res.ok) {
      showToast(res.message);
      return;
    }
    state = res.state;
    selectedCards = new Set();
    pendingInterpOptions = null;
    resultModalHidden = false;
    processEngineEvents(res.events);
    syncPrivateNotifications(getObservation(state, 0));
    onSessionChanged();
    render();
    scheduleCpuTurnIfNeeded();
  }

  function executeHumanPlay(cards, preferredStartRank) {
    const res = playCards(state, 0, cards, { preferredStartRank });
    if (!res.ok) {
      showToast(res.message);
      return;
    }
    state = res.state;
    selectedCards = new Set();
    pendingInterpOptions = null;
    processEngineEvents(res.events);
    syncPrivateNotifications(getObservation(state, 0));
    onSessionChanged();
    render();
    scheduleCpuTurnIfNeeded();
  }

  function handleHumanPlayClick() {
    if (!state || state.phase !== GAME_PHASES.PLAYING || state.turnSeat !== 0) return;
    const obs = getObservation(state, 0);
    const chosen = Array.from(selectedCards);
    const check = validatePlay(chosen, obs.myHand, obs.field, obs.bindState, obs.rules, {
      isRevolution: obs.isRevolution,
      is11Back: obs.is11Back,
    });
    if (!check.ok) {
      showToast(check.message);
      return;
    }
    if (check.interpretations && check.interpretations.length > 1) {
      pendingInterpOptions = check.interpretations.slice().sort((a, b) => a.startRank - b.startRank);
      render();
      return;
    }
    executeHumanPlay(chosen, check.hand.startRank);
  }

  function handleHumanPass() {
    if (!state || state.phase !== GAME_PHASES.PLAYING || state.turnSeat !== 0) return;
    const res = passTurn(state, 0);
    if (!res.ok) {
      showToast(res.message);
      return;
    }
    state = res.state;
    selectedCards = new Set();
    pendingInterpOptions = null;
    processEngineEvents(res.events);
    onSessionChanged();
    render();
    scheduleCpuTurnIfNeeded();
  }

  function handleHumanExchange() {
    if (!state || state.phase !== GAME_PHASES.EXCHANGING) return;
    const res = submitExchange(state, 0, Array.from(selectedCards));
    if (!res.ok) {
      showToast(res.message);
      return;
    }
    state = res.state;
    selectedCards = new Set();
    processEngineEvents(res.events);
    syncPrivateNotifications(getObservation(state, 0));
    onSessionChanged();
    render();
    scheduleCpuTurnIfNeeded();
  }

  function handleHumanPending() {
    if (!state || state.phase !== GAME_PHASES.WAITING_PENDING) return;
    const res = resolvePendingAction(state, 0, Array.from(selectedCards));
    if (!res.ok) {
      showToast(res.message);
      return;
    }
    state = res.state;
    selectedCards = new Set();
    processEngineEvents(res.events);
    syncPrivateNotifications(getObservation(state, 0));
    onSessionChanged();
    render();
    scheduleCpuTurnIfNeeded();
  }

  function getSelectionHint(obs) {
    const chosen = Array.from(selectedCards);

    if (obs.phase === GAME_PHASES.EXCHANGING) {
      const task = obs.exchangeInfo?.myRequiredTask;
      if (!task) return { tone: '', text: 'CPUのカード交換を待っています...' };
      const diff = task.count - chosen.length;
      if (diff === 0) return { tone: 'ok', text: `${task.count}枚選択済み。下のボタンで交換できます` };
      return { tone: '', text: `あと ${diff} 枚選んでください` };
    }

    if (obs.phase === GAME_PHASES.WAITING_PENDING) {
      const pending = obs.pendingAction;
      if (!pending?.canAct) return { tone: '', text: `${seatName(pending.seat)} の選択を待っています...` };
      const diff = pending.requiredCount - chosen.length;
      const actionVerb = pending.type === PENDING_TYPES.SEVEN_PASS ? '渡せます' : '捨てられます';
      if (diff === 0) return { tone: 'ok', text: `${pending.requiredCount}枚選択済み。下のボタンで${actionVerb}` };
      return { tone: '', text: `あと ${diff} 枚選んでください` };
    }

    if (obs.phase !== GAME_PHASES.PLAYING || obs.turnSeat !== 0) {
      return { tone: '', text: obs.turnSeat >= 0 ? `${seatName(obs.turnSeat)} が思考中...` : '' };
    }

    if (chosen.length === 0) {
      return {
        tone: '',
        text: obs.field ? '出すカードをタップして選択するか、パスできます' : '好きな役を選んで出してください',
      };
    }

    const check = validatePlay(chosen, obs.myHand, obs.field, obs.bindState, obs.rules, {
      isRevolution: obs.isRevolution,
      is11Back: obs.is11Back,
    });
    if (!check.ok) {
      return { tone: 'error', text: check.message };
    }

    const effects = detectCardEffects(check.hand, check.isSpade3Return, obs.rules);
    const badges = [];
    if (effects.triggersRevolution) badges.push('革命');
    if (effects.triggersEightCut) badges.push('8切り');
    if (effects.triggersElevenBack) badges.push('11バック');
    if (effects.triggersSpade3Return) badges.push('スペ3返し');
    if (effects.fiveSkipCount > 0) badges.push(`5飛び×${effects.fiveSkipCount}`);
    if (effects.triggersNineReverse) badges.push('9リバース');
    if (effects.sevenPassCount > 0) badges.push(`7渡し×${effects.sevenPassCount}`);
    if (effects.tenDiscardCount > 0) badges.push(`10捨て×${effects.tenDiscardCount}`);

    if (chosen.length === obs.myHand.length) {
      const foul = checkFoulFinish(check.hand, effects, obs.isReversed, obs.rules);
      if (foul.isFoul) {
        return {
          tone: 'warn',
          text: `注意：このまま出すと反則上がり（${foul.labels.join('・')}）になります`,
        };
      }
      return { tone: 'ok', text: `提出可能：${describeHandType(check.hand)}（上がり！）` };
    }

    const interpNote = check.interpretations?.length > 1 ? '（押すと配置を選択）' : '';
    const effectNote = badges.length > 0 ? ` [${badges.join('・')}]` : '';
    return {
      tone: 'ok',
      text: `提出可能：${describeHandType(check.hand)}${effectNote}${interpNote}`,
    };
  }

  function renderLobby() {
    const cfg = getConfig();
    const previewIds = [
      SPADE_3_ID,
      makeCardId(SUITS.HEART, RANK_8),
      makeCardId(SUITS.DIAMOND, RANK_A),
      JOKER_ID,
    ];
    const presetInfo = Object.entries(cfg.rulesConfig?.presets ?? {}).find(
      ([k]) => computeRuleHash(cfg.rules) === computeRuleHash(applySafePreset(cfg.rulesConfig, k))
    );
    const ruleLabel = presetInfo ? presetInfo[1].label : 'カスタムルール';

    const seatsHtml = cfg.cpuDifficulties
      .map((diffId, i) => {
        const info = getDifficultyInfo(diffId);
        return `
          <div class="lobby-seat-chip">
            <strong>CPU ${i + 1}（${['左', '上', '右'][i]}）</strong>
            <span class="muted">${escapeHtml(info ? info.labelJa : diffId)}</span>
          </div>
        `;
      })
      .join('');

    rootEl.innerHTML = `
      <div class="game-root">
        <section class="surface-card lobby-card">
          <h2 style="margin:0 0 6px; font-size:1.35rem; font-weight:800;">Daifugo AI Laboratory</h2>
          <p class="muted" style="margin:0;">あなた対CPU 3人の大富豪対局。CPUは公開情報と自分の手札だけで思考します。</p>
          <div class="lobby-preview-cards" aria-hidden="true">
            ${previewIds.map((id) => `<div class="lobby-preview-card">${createCardSvg(id)}</div>`).join('')}
          </div>
          <div style="display:flex; justify-content:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
            <span class="chip chip-primary">${escapeHtml(ruleLabel)}</span>
            <span class="chip">${cfg.rules.session.roundsPerSession === 0 ? '無制限連戦' : `${cfg.rules.session.roundsPerSession}戦セッション`}</span>
            <span class="chip">${cfg.rules.joker.count === 1 ? 'ジョーカー1枚' : 'ジョーカーなし'}</span>
          </div>
          <div class="lobby-seats">${seatsHtml}</div>
          <div style="display:flex; justify-content:center; flex-wrap:wrap; gap:10px;">
            <button type="button" class="btn btn-primary" data-action="start-session">
              ${getIconSvg('play', 18)}
              対戦を始める
            </button>
            <button type="button" class="btn btn-outlined" data-action="open-settings">
              ${getIconSvg('settings', 18)}
              ルール・CPU設定
            </button>
          </div>
          <p class="muted" style="font-size:0.78rem; margin:16px 0 0;">
            Phase 2：対戦＋14特殊ルール＋基本CPU（Lv1〜2）が動作中。AI育成・分析・IndexedDB保存は以降のPhaseで追加予定です。
          </p>
        </section>
      </div>
    `;
  }

  function applySafePreset(rulesConfig, key) {
    const base = rulesConfig?.rules ?? {};
    const over = rulesConfig?.presets?.[key]?.overrides ?? {};
    return {
      ...base,
      ...over,
      foulFinish: { ...(base.foulFinish ?? {}), ...(over.foulFinish ?? {}) },
      joker: { ...(base.joker ?? {}), ...(over.joker ?? {}) },
      exchange: { ...(base.exchange ?? {}), ...(over.exchange ?? {}) },
      session: { ...(base.session ?? {}), ...(over.session ?? {}) },
    };
  }

  function renderOpponentSeat(obs, seat, areaClass) {
    const meta = obs.playerMeta[seat];
    const isTurn = getActorSeat(state) === seat;
    const isFinished = meta.status !== PLAYER_STATUS.ACTIVE;
    const miniCount = Math.min(meta.handCount, 6);
    const backsHtml = Array.from({ length: miniCount }, () => `<div class="mini-back-wrap">${createCardBackSvg()}</div>`).join('');

    let badgeHtml = '';
    if (meta.rank) {
      const cls = meta.rank === 1 ? 'chip-success' : meta.status === PLAYER_STATUS.FOUL || meta.status === PLAYER_STATUS.MIYAKO_OCHI ? 'chip-danger' : 'chip-primary';
      badgeHtml = `<span class="chip ${cls}">${meta.rank}位</span>`;
    } else if (meta.prevClass) {
      badgeHtml = `<span class="chip">${escapeHtml(CLASS_LABELS_JA[meta.prevClass] ?? '')}</span>`;
    }

    const bubbleText = seatBubbles[seat] || (isTurn ? '思考中...' : '待機');
    const bubbleClass = seatBubbleKind[seat] || '';

    return `
      <div class="opponent-seat ${areaClass}${isTurn ? ' is-turn' : ''}${isFinished ? ' is-finished' : ''}">
        <div class="seat-header">
          <div class="seat-name-wrap">
            <div class="seat-name">${escapeHtml(meta.name)}</div>
            <div class="seat-sub">${escapeHtml(meta.difficulty ?? '')}</div>
          </div>
          ${badgeHtml}
        </div>
        <div class="seat-hand-row">
          <div class="mini-backs" aria-hidden="true">${backsHtml}</div>
          <div class="seat-count">${meta.handCount}枚</div>
        </div>
        <div class="seat-bubble ${bubbleClass}" title="${escapeHtml(bubbleText)}">${escapeHtml(bubbleText)}</div>
      </div>
    `;
  }

  function renderStatusChips(obs) {
    const chips = [];
    if (obs.isRevolution && obs.is11Back) {
      chips.push('<span class="chip chip-info">革命＋11バック（通常強さに相殺中）</span>');
    } else if (obs.isRevolution) {
      chips.push('<span class="chip chip-danger">革命中（強さ反転）</span>');
    } else if (obs.is11Back) {
      chips.push('<span class="chip chip-info">11バック中（強さ反転）</span>');
    }

    if (obs.bindState.type === BIND_TYPES.SUIT) {
      const marks = obs.bindState.suits.map((s) => SUIT_SYMBOLS[s]).join(' ');
      chips.push(`<span class="chip chip-warning">縛り：${marks}</span>`);
    } else if (obs.bindState.type === BIND_TYPES.GEKI) {
      const marks = obs.bindState.suits.map((s) => SUIT_SYMBOLS[s]).join(' ');
      const nextRank = Number.isInteger(obs.bindState.expectedRank) ? RANK_LABELS[obs.bindState.expectedRank] : '?';
      chips.push(`<span class="chip chip-danger">激縛り：${marks} 次は ${nextRank}</span>`);
    }

    if (obs.direction === -1) {
      chips.push('<span class="chip chip-primary">逆回り中</span>');
    }

    return chips.join('');
  }

  function renderResultModal(obs) {
    if (resultModalHidden) return '';
    if (obs.phase !== GAME_PHASES.ROUND_OVER && obs.phase !== GAME_PHASES.SESSION_OVER) return '';

    const isSessionOver = obs.phase === GAME_PHASES.SESSION_OVER;
    const summary = obs.roundSummary;
    const rows = [0, 1, 2, 3]
      .sort((a, b) => (summary.finalRanks[a] ?? 9) - (summary.finalRanks[b] ?? 9))
      .map((seat) => {
        const rank = summary.finalRanks[seat];
        const cls = CLASS_LABELS_JA[summary.classes[seat]] ?? '';
        const st = summary.statuses[seat];
        const note = st === PLAYER_STATUS.FOUL ? '（反則）' : st === PLAYER_STATUS.MIYAKO_OCHI ? '（都落ち）' : '';
        const sb = state.scoreboard[seat];
        const avg = sb.roundsPlayed > 0 ? (sb.totalRank / sb.roundsPlayed).toFixed(2) : '-';
        return `
          <tr>
            <td><strong>${rank}位</strong></td>
            <td>${escapeHtml(seatName(seat))}${note}</td>
            <td>${escapeHtml(cls)}</td>
            <td class="tabular">${sb.wins}勝 / 平均${avg}位</td>
          </tr>
        `;
      })
      .join('');

    const title = isSessionOver
      ? `セッション終了（全${obs.roundNumber}戦）`
      : `第 ${obs.roundNumber} 戦 結果`;
    const primaryBtn = isSessionOver
      ? `<button type="button" class="btn btn-primary" data-action="start-session">新しいセッションを始める</button>`
      : `<button type="button" class="btn btn-primary" data-action="next-round">第 ${obs.roundNumber + 1} 戦へ進む</button>`;

    return `
      <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="roundResultTitle">
        <div class="modal-card">
          <h2 id="roundResultTitle" class="modal-title">${escapeHtml(title)}</h2>
          <p class="muted" style="margin:0 0 12px; font-size:0.86rem;">
            総手数：${summary.turnCount}手 ／ 次戦の階級とカード交換が確定しました
          </p>
          <table class="data-table">
            <thead>
              <tr><th>順位</th><th>プレイヤー</th><th>階級</th><th>累計成績</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
          <div class="modal-actions">
            <button type="button" class="btn btn-outlined" data-action="toggle-result-modal">盤面を見る</button>
            ${isSessionOver ? `<button type="button" class="btn btn-tonal" data-action="open-settings">設定を変更</button>` : ''}
            ${primaryBtn}
          </div>
        </div>
      </div>
    `;
  }

  function render() {
    if (!state) {
      renderLobby();
      return;
    }

    const cfg = getConfig();
    const obs = getObservation(state, 0);
    const actorSeat = getActorSeat(state);
    const isHumanActionTurn =
      (obs.phase === GAME_PHASES.PLAYING && obs.turnSeat === 0) ||
      (obs.phase === GAME_PHASES.EXCHANGING && Boolean(obs.exchangeInfo?.myRequiredTask)) ||
      (obs.phase === GAME_PHASES.WAITING_PENDING && Boolean(obs.pendingAction?.canAct));

    // 手札整列設定を反映
    const displayHand = cfg.uiPrefs.autoSort
      ? obs.myHand
      : obs.myHand.slice().sort((a, b) => {
          if (isJoker(a)) return 1;
          if (isJoker(b)) return -1;
          const ra = getRankIndex(a);
          const rb = getRankIndex(b);
          if (ra !== rb) return ra - rb;
          return getSuit(a) - getSuit(b);
        });

    const roundLabel =
      obs.roundsPerSession === 0
        ? `第 ${obs.roundNumber} 戦（連戦）`
        : `第 ${obs.roundNumber} / ${obs.roundsPerSession} 戦`;
    const speedText = cfg.uiPrefs.cpuDelayMs <= 300 ? '速い' : cfg.uiPrefs.cpuDelayMs >= 1000 ? 'ゆっくり' : '普通';

    const fieldHtml = obs.field
      ? `
        <div class="field-cards">
          ${obs.field.cards.map((id) => `<div class="field-card-item">${createCardSvg(id)}</div>`).join('')}
        </div>
        <div class="field-meta">
          <span>${escapeHtml(seatName(obs.field.owner))}</span>
          <span>・</span>
          <span>${escapeHtml(describeHandType(obs.field))}</span>
          ${formatResolvedJokerHint(obs.field) ? `<span class="chip chip-primary">${escapeHtml(formatResolvedJokerHint(obs.field))}</span>` : ''}
        </div>
      `
      : `<div class="field-empty">場が空です<br /><span style="font-size:0.8rem; font-weight:500;">親（${escapeHtml(seatName(obs.turnSeat))}）が好きな役を出せます</span></div>`;

    const myMeta = obs.playerMeta[0];
    let myBadge = '';
    if (myMeta.rank) {
      const cls = myMeta.rank === 1 ? 'chip-success' : myMeta.status === PLAYER_STATUS.FOUL || myMeta.status === PLAYER_STATUS.MIYAKO_OCHI ? 'chip-danger' : 'chip-primary';
      myBadge = `<span class="chip ${cls}">${myMeta.rank}位</span>`;
    } else if (myMeta.prevClass) {
      myBadge = `<span class="chip">${escapeHtml(CLASS_LABELS_JA[myMeta.prevClass] ?? '')}</span>`;
    }

    let actionBannerHtml = '';
    if (obs.phase === GAME_PHASES.EXCHANGING && obs.exchangeInfo?.myRequiredTask) {
      const t = obs.exchangeInfo.myRequiredTask;
      actionBannerHtml = `<div class="action-banner">${getIconSvg('alert', 16)}カード交換：${escapeHtml(seatName(t.toSeat))} に返す不要なカードを <strong>${t.count}枚</strong> 選んでください</div>`;
    } else if (obs.phase === GAME_PHASES.WAITING_PENDING && obs.pendingAction?.canAct) {
      const p = obs.pendingAction;
      const msg =
        p.type === PENDING_TYPES.SEVEN_PASS
          ? `7渡し：${escapeHtml(seatName(p.targetSeat))} に渡すカードを <strong>${p.requiredCount}枚</strong> 選んでください`
          : `10捨て：場外に捨てるカードを <strong>${p.requiredCount}枚</strong> 選んでください`;
      actionBannerHtml = `<div class="action-banner warning">${getIconSvg('alert', 16)}${msg}</div>`;
    }

    const hint = getSelectionHint(obs);
    const chosenArr = Array.from(selectedCards);

    let controlsHtml = '';
    if (obs.phase === GAME_PHASES.PLAYING && obs.turnSeat === 0) {
      const check = chosenArr.length > 0
        ? validatePlay(chosenArr, obs.myHand, obs.field, obs.bindState, obs.rules, {
            isRevolution: obs.isRevolution,
            is11Back: obs.is11Back,
          })
        : { ok: false };
      controlsHtml = `
        <button type="button" class="btn btn-outlined" data-action="pass" ${obs.field ? '' : 'disabled'}>パス</button>
        <button type="button" class="btn btn-primary" data-action="play" ${check.ok ? '' : 'disabled'}>
          提出${chosenArr.length > 0 ? `（${chosenArr.length}枚）` : ''}
        </button>
        <button type="button" class="btn btn-text" data-action="clear-selection" ${chosenArr.length > 0 ? '' : 'disabled'}>解除</button>
      `;
    } else if (obs.phase === GAME_PHASES.EXCHANGING && obs.exchangeInfo?.myRequiredTask) {
      const req = obs.exchangeInfo.myRequiredTask.count;
      controlsHtml = `
        <button type="button" class="btn btn-primary" data-action="submit-exchange" ${chosenArr.length === req ? '' : 'disabled'}>
          交換する（${chosenArr.length}/${req}枚）
        </button>
        <button type="button" class="btn btn-text" data-action="clear-selection" ${chosenArr.length > 0 ? '' : 'disabled'}>解除</button>
      `;
    } else if (obs.phase === GAME_PHASES.WAITING_PENDING && obs.pendingAction?.canAct) {
      const req = obs.pendingAction.requiredCount;
      const label = obs.pendingAction.type === PENDING_TYPES.SEVEN_PASS ? '渡す' : '捨てる';
      controlsHtml = `
        <button type="button" class="btn btn-primary" data-action="submit-pending" ${chosenArr.length === req ? '' : 'disabled'}>
          ${label}（${chosenArr.length}/${req}枚）
        </button>
        <button type="button" class="btn btn-text" data-action="clear-selection" ${chosenArr.length > 0 ? '' : 'disabled'}>解除</button>
      `;
    } else if (obs.phase === GAME_PHASES.ROUND_OVER || obs.phase === GAME_PHASES.SESSION_OVER) {
      controlsHtml = `
        <button type="button" class="btn btn-tonal" data-action="toggle-result-modal">結果を見る</button>
        ${obs.phase === GAME_PHASES.ROUND_OVER
          ? `<button type="button" class="btn btn-primary" data-action="next-round">次のゲームへ</button>`
          : `<button type="button" class="btn btn-primary" data-action="start-session">新規セッション</button>`}
      `;
    }

    const interpHtml =
      pendingInterpOptions && pendingInterpOptions.length > 1
        ? `
          <div class="interp-picker">
            <div class="interp-picker-title">ジョーカーの階段配置を選んでください</div>
            <div class="interp-picker-buttons">
              ${pendingInterpOptions
                .map(
                  (opt, idx) =>
                    `<button type="button" class="btn btn-tonal btn-sm" data-action="choose-interp" data-interp-idx="${idx}">${escapeHtml(describeStaircaseOption(opt))}</button>`
                )
                .join('')}
              <button type="button" class="btn btn-text btn-sm" data-action="cancel-interp">キャンセル</button>
            </div>
          </div>
        `
        : '';

    const dirtyHtml = settingsDirty
      ? `
        <div class="settings-dirty-banner">
          <span>ルールまたはCPU設定が変更されています。新しいセッションから反映されます。</span>
          <button type="button" class="btn btn-primary btn-sm" data-action="start-session">今すぐ適用してやり直す</button>
        </div>
      `
      : '';

    const logHtml = logOpen
      ? `
        <section class="log-panel" aria-label="対戦ログ">
          <div class="log-header">
            <strong>対戦ログ（最新${uiLog.length}件）</strong>
            <button type="button" class="btn btn-text btn-sm" data-action="close-log">閉じる</button>
          </div>
          <ul class="log-list">
            ${uiLog.map((item) => `<li><span class="log-turn">${item.turnNumber > 0 ? `#${item.turnNumber}` : '—'}</span><span>${escapeHtml(item.text)}</span></li>`).join('')}
          </ul>
        </section>
      `
      : '';

    const handCardsHtml = displayHand
      .map((cardId) => {
        const selected = selectedCards.has(cardId);
        return `
          <button
            type="button"
            class="card-btn${selected ? ' selected' : ''}"
            data-action="toggle-card"
            data-card-id="${cardId}"
            aria-pressed="${selected ? 'true' : 'false'}"
            ${isHumanActionTurn ? '' : 'disabled'}
          >
            ${createCardSvg(cardId)}
          </button>
        `;
      })
      .join('');

    const showTurnBadge =
      isHumanActionTurn
        ? '<span class="chip chip-primary">あなたのターン</span>'
        : actorSeat >= 0
          ? `<span class="chip">${escapeHtml(seatName(actorSeat))} の手番</span>`
          : '';

    rootEl.innerHTML = `
      <div class="game-root">
        <div class="game-toolbar">
          <div class="game-toolbar-meta">
            <span>${escapeHtml(roundLabel)}</span>
            <span class="muted">手数 ${obs.turnNumber}</span>
          </div>
          <div class="game-toolbar-actions">
            <button type="button" class="btn btn-outlined btn-sm" data-action="cycle-speed">
              ${getIconSvg('speed', 16)}速度：${speedText}
            </button>
            <button type="button" class="btn btn-outlined btn-sm" data-action="toggle-log">
              ${getIconSvg('list', 16)}ログ
            </button>
            <button type="button" class="btn btn-outlined btn-sm" data-action="start-session">
              ${getIconSvg('refresh', 16)}新規
            </button>
          </div>
        </div>

        ${dirtyHtml}

        <div class="game-table">
          ${renderOpponentSeat(obs, 1, 'seat-left')}
          ${renderOpponentSeat(obs, 2, 'seat-top')}
          ${renderOpponentSeat(obs, 3, 'seat-right')}
          <div class="table-center">
            <div class="field-zone">
              ${eventBanner ? `<div class="event-banner ${eventBanner.tone}">${escapeHtml(eventBanner.text)}</div>` : ''}
              ${fieldHtml}
            </div>
          </div>
          <div class="table-status-bar">${renderStatusChips(obs)}</div>
        </div>

        <section class="player-zone${isHumanActionTurn ? ' is-turn' : ''}" aria-label="あなたの手札">
          <div class="player-header">
            <div class="player-identity">
              <span class="player-name">あなた（${displayHand.length}枚）</span>
              ${myBadge}
              ${showTurnBadge}
            </div>
            <button type="button" class="btn btn-text btn-sm" data-action="toggle-layout">
              ${cfg.uiPrefs.handLayout === 'fan' ? '折り返し表示' : '重ね表示'}
            </button>
          </div>

          ${actionBannerHtml}

          <div class="hand-scroll">
            <div class="hand-cards ${cfg.uiPrefs.handLayout === 'fan' ? 'layout-fan' : 'layout-row'}">
              ${displayHand.length > 0 ? handCardsHtml : '<span class="muted" style="padding:20px;">手札はありません</span>'}
            </div>
          </div>

          <div class="selection-hint ${hint.tone}">${escapeHtml(hint.text)}</div>
          ${interpHtml}
          <div class="player-controls">${controlsHtml}</div>
        </section>

        ${logHtml}
        ${renderResultModal(obs)}
      </div>
    `;
  }

  function bindEvents() {
    if (bound) return;
    bound = true;

    rootEl.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');

      if (action === 'toggle-card') {
        const cardId = Number.parseInt(btn.getAttribute('data-card-id'), 10);
        if (selectedCards.has(cardId)) selectedCards.delete(cardId);
        else selectedCards.add(cardId);
        pendingInterpOptions = null;
        render();
        return;
      }

      if (action === 'clear-selection') {
        selectedCards.clear();
        pendingInterpOptions = null;
        render();
        return;
      }

      if (action === 'play') {
        handleHumanPlayClick();
        return;
      }

      if (action === 'pass') {
        handleHumanPass();
        return;
      }

      if (action === 'submit-exchange') {
        handleHumanExchange();
        return;
      }

      if (action === 'submit-pending') {
        handleHumanPending();
        return;
      }

      if (action === 'choose-interp') {
        const idx = Number.parseInt(btn.getAttribute('data-interp-idx'), 10);
        const chosen = pendingInterpOptions?.[idx];
        if (chosen) {
          executeHumanPlay(Array.from(selectedCards), chosen.startRank);
        }
        return;
      }

      if (action === 'cancel-interp') {
        pendingInterpOptions = null;
        render();
        return;
      }

      if (action === 'start-session') {
        startNewSession();
        return;
      }

      if (action === 'next-round') {
        handleNextRound();
        return;
      }

      if (action === 'toggle-result-modal') {
        resultModalHidden = !resultModalHidden;
        render();
        return;
      }

      if (action === 'toggle-log') {
        logOpen = !logOpen;
        render();
        return;
      }

      if (action === 'close-log') {
        logOpen = false;
        render();
        return;
      }

      if (action === 'toggle-layout') {
        const cur = getConfig().uiPrefs.handLayout;
        onUpdatePrefs({ handLayout: cur === 'fan' ? 'row' : 'fan' });
        render();
        return;
      }

      if (action === 'cycle-speed') {
        const cur = getConfig().uiPrefs.cpuDelayMs;
        const next = cur <= 300 ? 650 : cur >= 1000 ? 250 : 1100;
        onUpdatePrefs({ cpuDelayMs: next });
        render();
        return;
      }

      if (action === 'open-settings') {
        onOpenSettings();
      }
    });
  }

  return {
    mount() {
      bindEvents();
      isActiveView = true;
      checkSettingsDirty();
      render();
      scheduleCpuTurnIfNeeded();
    },
    onLeave() {
      isActiveView = false;
      clearCpuTimer();
    },
    onPrefsUpdated() {
      checkSettingsDirty();
      if (isActiveView) render();
    },
    startNewSession,
    getDashboardSummary() {
      if (!state) return null;
      const human = state.scoreboard[0];
      return {
        currentRound: state.currentRound,
        roundsPerSession: state.roundsPerSession,
        roundsPlayed: human.roundsPlayed,
        wins: human.wins,
        avgRank: human.roundsPlayed > 0 ? human.totalRank / human.roundsPlayed : null,
        scoreboard: state.scoreboard.map((e) => ({ ...e })),
        recentRounds: state.roundHistory.slice(-5).reverse(),
      };
    },
  };
}
