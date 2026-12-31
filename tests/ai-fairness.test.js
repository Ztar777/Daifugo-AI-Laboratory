import {
  GAME_PHASES,
  JOKER_ID,
  RANK_3,
  RANK_4,
  RANK_5,
  RANK_7,
  SUITS,
  makeCardId,
} from '../js/core/constants.js';
import {
  applyAction,
  createGameSession,
  getObservation,
  playCards,
  startNextRound,
} from '../js/core/game-engine.js';
import { assertObservationIsFair } from '../js/core/observation-builder.js';
import {
  AI_DIFFICULTIES,
  chooseAiAction,
  isDifficultyImplemented,
} from '../js/ai/ai-manager.js';
import { analyzeHand } from '../js/ai/hand-analyzer.js';
import { normalizeRules } from '../js/rules/rule-engine.js';
import { assert, assertEqual, assertThrows, createTestSuite, yieldToBrowser } from './runner.js';

const S = (r) => makeCardId(SUITS.SPADE, r);
const H = (r) => makeCardId(SUITS.HEART, r);
const D = (r) => makeCardId(SUITS.DIAMOND, r);

function getActiveActorSeat(state) {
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

function checkCardConservation(state) {
  const expected = 52 + state.rules.joker.count;
  const seen = new Set();
  let count = 0;

  for (const hand of state.hands) {
    for (const c of hand) {
      count += 1;
      if (seen.has(c)) return `重複カード検出: ${c}`;
      seen.add(c);
    }
  }
  for (const c of state.discardPile) {
    count += 1;
    if (seen.has(c)) return `捨て札と重複検出: ${c}`;
    seen.add(c);
  }
  if (count !== expected) return `総枚数不一致: ${count} / 期待 ${expected}`;
  return null;
}

export function createAiFairnessSuite() {
  const suite = createTestSuite(
    'ai',
    'AI公平性・1,000戦Fuzz・Lv1 vs Lv2実測テスト',
    '手札非参照の機械的検査、全ルール混在1,000ラウンド完走、同一配牌4席回転での強さ序列を検証'
  );

  suite.test('公平性境界：Observationが凍結され禁止キーを含まず、7渡しの秘密も漏れない', () => {
    const s = createGameSession({
      seed: 314,
      rules: normalizeRules({ sevenPass: true }),
    }).state;
    const rigged = {
      ...s,
      hands: [[S(RANK_7), H(RANK_3)], [D(RANK_4), S(RANK_5)], [H(RANK_4)], [D(RANK_5)]],
      turnSeat: 0,
    };

    for (let seat = 0; seat < 4; seat += 1) {
      const obs = getObservation(rigged, seat);
      const check = assertObservationIsFair(obs);
      assert(check.valid, `seat ${seat}: ${check.reason}`);
    }

    const p7 = playCards(rigged, 0, [S(RANK_7)]).state;
    const passDone = applyAction(p7, { type: 'SEVEN_PASS', seat: 0, cards: [H(RANK_3)] }).state;

    // 当事者0, 1のみ履歴を持ち、2, 3には一切漏れない
    assertEqual(getObservation(passDone, 0).myPrivateEvents.length, 1);
    assertEqual(getObservation(passDone, 1).myPrivateEvents.length, 1);
    assertEqual(getObservation(passDone, 2).myPrivateEvents.length, 0);
    assertEqual(getObservation(passDone, 3).myPrivateEvents.length, 0);
  });

  suite.test('難易度管理：Lv1〜2のみ実装済みで、未実装レベル(Lv3〜9)は偽装せずエラー', () => {
    assertEqual(AI_DIFFICULTIES.length, 9);
    assertEqual(isDifficultyImplemented('Beginner'), true);
    assertEqual(isDifficultyImplemented('Easy'), true);
    assertEqual(isDifficultyImplemented('Normal'), false);
    assertEqual(isDifficultyImplemented('God Mode'), false);

    const obs = getObservation(createGameSession({ seed: 11 }).state, 0);
    assertThrows(() => chooseAiAction(obs, { difficulty: 'God Mode' }));
  });

  suite.test('手札分析：自然階段とペアを認識して最小手数目安を返す', () => {
    const analysis = analyzeHand(
      [S(RANK_3), S(RANK_4), S(RANK_5), H(RANK_7), D(RANK_7), JOKER_ID],
      false,
      normalizeRules({ staircase: true, revolution: true })
    );
    assertEqual(analysis.staircaseRuns.length, 1);
    assertEqual(analysis.rankCounts[RANK_7], 2);
    assertEqual(analysis.jokerCount, 1);
    assert(analysis.estimatedTurns <= 3, `手数見積もり過大: ${analysis.estimatedTurns}`);
  });

  suite.test('1,000戦 Fuzz検証：全プリセット混在でエラー0・無限ループ0・53枚保存', async (ctx) => {
    const rulePresets = [
      { label: '標準', rules: normalizeRules({}) },
      {
        label: '入門',
        rules: normalizeRules({
          elevenBack: false,
          spade3Return: false,
          miyakoOchi: false,
          foulFinish: { enabled: false },
        }),
      },
      {
        label: 'フル特殊',
        rules: normalizeRules({
          staircaseRevolution: true,
          gekiBind: true,
          fiveSkip: true,
          sevenPass: true,
          tenDiscard: true,
          nineReverse: true,
        }),
      },
    ];

    const totalSessions = 200;
    const roundsPerSession = 5; // 200 × 5 = 1,000 ラウンド
    let completedRounds = 0;
    let totalSteps = 0;

    for (let sessIdx = 0; sessIdx < totalSessions; sessIdx += 1) {
      const preset = rulePresets[sessIdx % rulePresets.length];
      const seats = [
        { difficulty: sessIdx % 2 === 0 ? 'Easy' : 'Beginner', isHuman: false },
        { difficulty: 'Beginner', isHuman: false },
        { difficulty: 'Easy', isHuman: false },
        { difficulty: sessIdx % 3 === 0 ? 'Easy' : 'Beginner', isHuman: false },
      ];

      let res = createGameSession({
        seed: 50000 + sessIdx * 17,
        rules: preset.rules,
        players: seats,
        roundsPerSession,
        recordDetailedLog: false,
      });
      assert(res.ok, res.message);
      let state = res.state;

      for (let r = 0; r < roundsPerSession; r += 1) {
        if (r > 0) {
          res = startNextRound(state);
          assert(res.ok, `session ${sessIdx} round ${r + 1}: ${res.message}`);
          state = res.state;
        }

        let steps = 0;
        const maxSteps = 800;
        while (
          state.phase === GAME_PHASES.EXCHANGING ||
          state.phase === GAME_PHASES.PLAYING ||
          state.phase === GAME_PHASES.WAITING_PENDING
        ) {
          steps += 1;
          totalSteps += 1;
          assert(steps <= maxSteps, `無限ループの疑い (session=${sessIdx}, round=${r + 1}, preset=${preset.label})`);

          const actorSeat = getActiveActorSeat(state);
          assert(actorSeat >= 0, `操作対象席が特定不可 (phase=${state.phase})`);

          const obs = getObservation(state, actorSeat);
          const action = chooseAiAction(obs, {
            difficulty: seats[actorSeat].difficulty,
            verifyFairness: completedRounds < 15 || steps % 25 === 0,
          });
          assert(action !== null, `AIがnullを返した (seat=${actorSeat}, phase=${state.phase})`);

          res = applyAction(state, action);
          assert(res.ok, `不正アクション (preset=${preset.label}, err=${res.code}: ${res.message})`);
          state = res.state;

          if (completedRounds < 20 || steps % 20 === 0) {
            const leak = checkCardConservation(state);
            assert(leak === null, `session ${sessIdx} round ${r + 1}: ${leak}`);
          }
        }

        const endLeak = checkCardConservation(state);
        assert(endLeak === null, `終局時${endLeak}`);
        assert(
          state.finalRanks &&
            state.finalRanks.slice().sort((a, b) => a - b).join(',') === '1,2,3,4',
          `順位異常: ${JSON.stringify(state.finalRanks)}`
        );
        completedRounds += 1;
      }

      if ((sessIdx + 1) % 20 === 0) {
        ctx.setDetail(`進行中: ${completedRounds} / 1,000 戦（累計 ${totalSteps.toLocaleString()} 手）`);
        await yieldToBrowser();
      }
    }

    ctx.recordMetric('rounds', completedRounds);
    ctx.recordMetric('steps', totalSteps);
    ctx.setDetail(`${completedRounds} 戦 / ${totalSteps.toLocaleString()} 手 完了`);
  });

  suite.test('Lv1 vs Lv2 実測比較（同一配牌4席回転 80戦）でLv2がLv1を上回る', async (ctx) => {
    const dealCount = 20; // 20配牌 × 4席回転 = 80戦
    const rules = normalizeRules({});
    let easyGames = 0;
    let easyRankSum = 0;
    let easyWins = 0;
    let begGames = 0;
    let begRankSum = 0;
    let begWins = 0;

    for (let d = 0; d < dealCount; d += 1) {
      for (let easySeat = 0; easySeat < 4; easySeat += 1) {
        const players = [0, 1, 2, 3].map((seat) => ({
          isHuman: false,
          difficulty: seat === easySeat ? 'Easy' : 'Beginner',
        }));

        let state = createGameSession({
          seed: 90000 + d,
          rules,
          players,
          roundsPerSession: 1,
          recordDetailedLog: false,
        }).state;

        let guard = 0;
        while (
          state.phase === GAME_PHASES.EXCHANGING ||
          state.phase === GAME_PHASES.PLAYING ||
          state.phase === GAME_PHASES.WAITING_PENDING
        ) {
          guard += 1;
          assert(guard <= 600, 'ベンチマーク中に上限手数へ到達');
          const actorSeat = getActiveActorSeat(state);
          const obs = getObservation(state, actorSeat);
          const action = chooseAiAction(obs, {
            difficulty: players[actorSeat].difficulty,
            verifyFairness: false,
          });
          const res = applyAction(state, action);
          assert(res.ok, res.message);
          state = res.state;
        }

        for (let s = 0; s < 4; s += 1) {
          const rank = state.finalRanks[s];
          if (s === easySeat) {
            easyGames += 1;
            easyRankSum += rank;
            if (rank === 1) easyWins += 1;
          } else {
            begGames += 1;
            begRankSum += rank;
            if (rank === 1) begWins += 1;
          }
        }
      }
      if ((d + 1) % 5 === 0) {
        ctx.setDetail(`ベンチマーク中: ${(d + 1) * 4} / ${dealCount * 4} 戦`);
        await yieldToBrowser();
      }
    }

    const easyAvgRank = easyRankSum / easyGames;
    const begAvgRank = begRankSum / begGames;
    const easyWinRate = (easyWins / easyGames) * 100;
    const begWinRate = (begWins / begGames) * 100;

    ctx.recordMetric('easyAvgRank', easyAvgRank.toFixed(2));
    ctx.recordMetric('easyWinRate', `${easyWinRate.toFixed(1)}%`);
    ctx.recordMetric('begAvgRank', begAvgRank.toFixed(2));
    ctx.recordMetric('begWinRate', `${begWinRate.toFixed(1)}%`);
    ctx.recordMetric('games', easyGames);

    assert(
      easyAvgRank < begAvgRank,
      `Easy平均順位(${easyAvgRank.toFixed(2)}) が Beginner(${begAvgRank.toFixed(2)}) を下回るべき`
    );
  });

  return suite;
}
