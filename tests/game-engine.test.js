import {
  DIAMOND_3_ID,
  GAME_PHASES,
  PLAYER_CLASSES,
  RANK_3,
  RANK_4,
  RANK_5,
  RANK_6,
  RANK_7,
  RANK_8,
  RANK_9,
  SUITS,
  makeCardId,
} from '../js/core/constants.js';
import { createAndDeal, verifyDeckIntegrity } from '../js/core/deck-manager.js';
import {
  createGameSession,
  getLegalActions,
  passTurn,
  playCards,
  startNextRound,
} from '../js/core/game-engine.js';
import { PLAYER_STATUS, createSessionState } from '../js/core/game-state.js';
import { validatePlay } from '../js/core/hand-validator.js';
import { normalizeRules } from '../js/rules/rule-engine.js';
import { assert, assertDeepEqual, assertEqual, createTestSuite } from './runner.js';

const S = (r) => makeCardId(SUITS.SPADE, r);
const H = (r) => makeCardId(SUITS.HEART, r);
const D = (r) => makeCardId(SUITS.DIAMOND, r);
const C = (r) => makeCardId(SUITS.CLUB, r);

export function createGameEngineSuite() {
  const suite = createTestSuite(
    'engine',
    'ゲームエンジン基本動作テスト',
    '配布の正確性・シード再現性・不正提出ブロック・場流し・階級割当・状態不変性を検証'
  );

  suite.test('配布整合性：100回配布して重複・欠落・不正IDがゼロ', () => {
    for (let i = 0; i < 100; i += 1) {
      const dealt = createAndDeal({ seed: 1000 + i, playerCount: 4, jokerCount: 1 });
      const check = verifyDeckIntegrity(dealt.hands, 1);
      assert(check.valid, `seed ${1000 + i}: ${JSON.stringify(check)}`);
    }
    const noJoker = createAndDeal({ seed: 2026, playerCount: 4, jokerCount: 0 });
    assert(verifyDeckIntegrity(noJoker.hands, 0).valid, 'ジョーカー0枚設定の52枚検証に失敗');
  });

  suite.test('決定論的再現性：同じシードなら毎回まったく同じ配牌になる', () => {
    const a = createGameSession({ seed: 'daifugo-seed-42' }).state;
    const b = createGameSession({ seed: 'daifugo-seed-42' }).state;
    const c = createGameSession({ seed: 'daifugo-seed-43' }).state;
    assertDeepEqual(a.hands, b.hands, '同じシードで配牌が一致しない');
    assert(JSON.stringify(a.hands) !== JSON.stringify(c.hands), '別シードで配牌が同一');
  });

  suite.test('1戦目の先手は♦3を持つプレイヤーになる', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const s = createGameSession({ seed }).state;
      assert(s.hands[s.turnSeat].includes(DIAMOND_3_ID), `seed ${seed}: 先手が♦3を持っていない`);
    }
  });

  suite.test('不正なカード提出をすべて正しく拒否する', () => {
    const hand = [S(RANK_3), H(RANK_4), D(RANK_5)];
    const rules = normalizeRules({});
    assertEqual(validatePlay([], hand, null, null, rules).ok, false, '空選択');
    assertEqual(validatePlay([S(RANK_3), S(RANK_3)], hand, null, null, rules).ok, false, '重複');
    assertEqual(validatePlay([99], hand, null, null, rules).ok, false, '範囲外ID');
    assertEqual(validatePlay([S(RANK_6)], hand, null, null, rules).ok, false, '手札外カード');
    assertEqual(validatePlay([S(RANK_3), H(RANK_4)], hand, null, null, rules).ok, false, '別数字異スート');

    const s = createGameSession({ seed: 7 }).state;
    const wrongTurn = (s.turnSeat + 1) % 4;
    assertEqual(playCards(s, wrongTurn, [s.hands[wrongTurn][0]]).ok, false, '手番外操作');
    assertEqual(passTurn(s, s.turnSeat).ok, false, '空場でのパス');
  });

  suite.test('全員パスで場が流れ、親が上がり済みなら次の生存者から再開', () => {
    const base = createSessionState({ rules: normalizeRules({}), roundsPerSession: 3 });
    const state = {
      ...base,
      matchId: 'm_pass_test',
      currentRound: 1,
      phase: GAME_PHASES.PLAYING,
      hands: [[S(RANK_6)], [H(RANK_7), H(RANK_8)], [D(RANK_7), D(RANK_9)], [C(RANK_7), C(RANK_8)]],
      turnSeat: 0,
      playerStatuses: [
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
      ],
    };
    // Seat 0 が最後の手札 S6 で上がって場に残る
    let cur = playCards(state, 0, [S(RANK_6)]).state;
    assertEqual(cur.playerStatuses[0], PLAYER_STATUS.FINISHED);
    assertEqual(cur.turnSeat, 1);

    cur = passTurn(cur, 1).state;
    cur = passTurn(cur, 2).state;
    cur = passTurn(cur, 3).state;
    assertEqual(cur.field, null, '生存者全員パスで場がリセットされる');
    assertEqual(cur.turnSeat, 1, '親上がり済みなら次の生存者(Seat 1)から再開');
  });

  suite.test('最終順位は4階級（大富豪・富豪・貧民・大貧民）となり平民を含まない', () => {
    const base = createSessionState({ rules: normalizeRules({}), roundsPerSession: 2 });
    const state = {
      ...base,
      matchId: 'm_rank_test',
      currentRound: 1,
      phase: GAME_PHASES.PLAYING,
      hands: [[S(RANK_4)], [H(RANK_5)], [D(RANK_6)], [C(RANK_7)]],
      turnSeat: 0,
      playerStatuses: [
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
      ],
    };
    let cur = playCards(state, 0, [S(RANK_4)]).state;
    cur = playCards(cur, 1, [H(RANK_5)]).state;
    cur = playCards(cur, 2, [D(RANK_6)]).state;

    assertEqual(cur.phase, GAME_PHASES.ROUND_OVER);
    assertDeepEqual(cur.finalRanks, [1, 2, 3, 4]);
    assertDeepEqual(cur.roundClasses, [
      PLAYER_CLASSES.DAIFUGO,
      PLAYER_CLASSES.FUGO,
      PLAYER_CLASSES.HINMIN,
      PLAYER_CLASSES.DAIHINMIN,
    ]);
    assert(!cur.roundClasses.includes(PLAYER_CLASSES.HEIMIN), '4人戦に平民は割り当てない');
  });

  suite.test('不変性：playCards / passTurn 実行後に元の state が書き換わらない', () => {
    const s = createGameSession({ seed: 55 }).state;
    const beforeSnapshot = JSON.stringify({
      hands: s.hands,
      turnSeat: s.turnSeat,
      turnNumber: s.turnNumber,
      discardPile: s.discardPile,
      field: s.field,
    });
    const legal = getLegalActions(s, s.turnSeat);
    assert(legal.length > 0);
    const res = playCards(s, s.turnSeat, legal[0].cards);
    assert(res.ok);

    const afterSnapshot = JSON.stringify({
      hands: s.hands,
      turnSeat: s.turnSeat,
      turnNumber: s.turnNumber,
      discardPile: s.discardPile,
      field: s.field,
    });
    assertEqual(beforeSnapshot, afterSnapshot, '元stateが破壊的に書き換えられた');
  });

  suite.test('セッション終了：指定ラウンド完了で SESSION_OVER に遷移する', () => {
    const base = createSessionState({ rules: normalizeRules({}), roundsPerSession: 1 });
    const started = startNextRound(base, { seed: 99 }).state;
    const nearEnd = {
      ...started,
      hands: [[S(RANK_4)], [H(RANK_5)], [D(RANK_6)], [C(RANK_7)]],
      turnSeat: 0,
      playerStatuses: [
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
        PLAYER_STATUS.ACTIVE,
      ],
    };
    let cur = playCards(nearEnd, 0, [S(RANK_4)]).state;
    cur = playCards(cur, 1, [H(RANK_5)]).state;
    cur = playCards(cur, 2, [D(RANK_6)]).state;
    assertEqual(cur.phase, GAME_PHASES.SESSION_OVER);
    assertEqual(cur.scoreboard[0].wins, 1);
  });

  return suite;
}
