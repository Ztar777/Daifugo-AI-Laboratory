import {
  BIND_TYPES,
  DIAMOND_3_ID,
  GAME_PHASES,
  JOKER_ID,
  PLAYER_CLASSES,
  RANK_10,
  RANK_2,
  RANK_3,
  RANK_4,
  RANK_5,
  RANK_6,
  RANK_7,
  RANK_8,
  RANK_9,
  RANK_A,
  RANK_J,
  RANK_K,
  RANK_Q,
  SPADE_3_ID,
  SUITS,
  makeCardId,
} from '../js/core/constants.js';
import { verifyDeckIntegrity } from '../js/core/deck-manager.js';
import { analyzeCardSelection, validatePlay } from '../js/core/hand-validator.js';
import {
  applyAction,
  createGameSession,
  passTurn,
  playCards,
  resolvePendingAction,
  startNextRound,
  submitExchange,
} from '../js/core/game-engine.js';
import { PLAYER_STATUS, createSessionState } from '../js/core/game-state.js';
import {
  applyPreset,
  computeRuleHash,
  createEmptyBindState,
  normalizeRules,
} from '../js/rules/rule-engine.js';
import { assert, assertDeepEqual, assertEqual, createTestSuite } from './runner.js';

const S = (rank) => makeCardId(SUITS.SPADE, rank);
const H = (rank) => makeCardId(SUITS.HEART, rank);
const D = (rank) => makeCardId(SUITS.DIAMOND, rank);
const C = (rank) => makeCardId(SUITS.CLUB, rank);

function makePlayingState(hands, rulesOverride = {}, extra = {}) {
  const rules = normalizeRules(rulesOverride);
  const base = createSessionState({ rules, roundsPerSession: 5 });
  return {
    ...base,
    matchId: 'test_match',
    currentRound: 1,
    phase: GAME_PHASES.PLAYING,
    hands: hands.map((h) => h.slice()),
    turnSeat: extra.turnSeat ?? 0,
    direction: extra.direction ?? 1,
    isRevolution: extra.isRevolution ?? false,
    is11Back: extra.is11Back ?? false,
    bindState: extra.bindState ?? createEmptyBindState(),
    field: extra.field ?? null,
    lastPlaySeat: extra.lastPlaySeat ?? null,
    prevClasses: extra.prevClasses ?? [null, null, null, null],
    playerStatuses: extra.playerStatuses ?? [
      PLAYER_STATUS.ACTIVE,
      PLAYER_STATUS.ACTIVE,
      PLAYER_STATUS.ACTIVE,
      PLAYER_STATUS.ACTIVE,
    ],
    discardPile: extra.discardPile ? extra.discardPile.slice() : [],
  };
}

export function createRuleEngineSuite() {
  const suite = createTestSuite(
    'rules',
    '特殊ルール判定テスト（全14種＋交換＋JSON）',
    '革命・8切り・11バック・スペ3返し・縛り・激縛り・階段・5飛び・7渡し・10捨て・9リバース・都落ち・反則上がり・ジョーカー・交換を検証'
  );

  suite.test('default-rules.json が正しく読み込め、全3プリセットが適用できる', async () => {
    const res = await fetch('../data/default-rules.json');
    assert(res.ok, `JSON読み込みに失敗しました (HTTP ${res.status})`);
    const json = await res.json();
    assertEqual(json.schemaVersion, 1);
    assert(json.rules && json.presets, 'rules / presets が見つかりません');

    const standard = applyPreset(json, 'standard');
    const beginner = applyPreset(json, 'beginner');
    const localFull = applyPreset(json, 'localFull');
    assertEqual(standard.revolution, true);
    assertEqual(beginner.foulFinish.enabled, false);
    assertEqual(localFull.gekiBind, true);
    assertEqual(localFull.fiveSkip, true);
    assertEqual(localFull.sevenPass, true);
    assertEqual(localFull.tenDiscard, true);
    assertEqual(localFull.nineReverse, true);
    assert(computeRuleHash(standard) !== computeRuleHash(localFull), 'ルールハッシュが同じです');
  });

  suite.test('革命：同ランク4枚で強さが反転し、もう一度4枚で元に戻る', () => {
    const s0 = makePlayingState(
      [
        [S(RANK_3), H(RANK_3), D(RANK_3), C(RANK_3), S(RANK_5)],
        [S(RANK_4), H(RANK_4), D(RANK_4), C(RANK_4), H(RANK_6)],
        [S(RANK_2)],
        [H(RANK_2)],
      ],
      { revolution: true }
    );
    const r1 = playCards(s0, 0, [S(RANK_3), H(RANK_3), D(RANK_3), C(RANK_3)]);
    assert(r1.ok, r1.message);
    assertEqual(r1.state.isRevolution, true);
    assert(r1.events.some((e) => e.type === 'REVOLUTION'));

    // 革命中は 4 の4枚出しが 3 の4枚出しより弱いので出せない
    const bad = playCards(r1.state, 1, [S(RANK_4), H(RANK_4), D(RANK_4), C(RANK_4)]);
    assertEqual(bad.ok, false);

    // 場が流れた後に再度4枚出しで革命解除
    let cur = r1.state;
    cur = passTurn(cur, 1).state;
    cur = passTurn(cur, 2).state;
    cur = passTurn(cur, 3).state;
    assertEqual(cur.field, null);
    assertEqual(cur.isRevolution, true);

    cur = { ...cur, turnSeat: 1 };
    const r2 = playCards(cur, 1, [S(RANK_4), H(RANK_4), D(RANK_4), C(RANK_4)]);
    assert(r2.ok, r2.message);
    assertEqual(r2.state.isRevolution, false, '革命返しで通常状態に戻るはず');
  });

  suite.test('階段革命：OFF時は不発、ON時は4枚階段で発動する', () => {
    const hand = [S(RANK_3), S(RANK_4), S(RANK_5), S(RANK_6), H(RANK_9)];
    const offRes = playCards(
      makePlayingState([hand, [H(RANK_A)], [D(RANK_A)], [C(RANK_A)]], {
        staircase: true,
        staircaseRevolution: false,
      }),
      0,
      [S(RANK_3), S(RANK_4), S(RANK_5), S(RANK_6)]
    );
    assert(offRes.ok);
    assertEqual(offRes.state.isRevolution, false);

    const onRes = playCards(
      makePlayingState([hand, [H(RANK_A)], [D(RANK_A)], [C(RANK_A)]], {
        staircase: true,
        staircaseRevolution: true,
      }),
      0,
      [S(RANK_3), S(RANK_4), S(RANK_5), S(RANK_6)]
    );
    assert(onRes.ok);
    assertEqual(onRes.state.isRevolution, true);
  });

  suite.test('8切り：単体8と階段(6-7-8)で場が流れ、出した人の連続手番になる', () => {
    const single = playCards(
      makePlayingState([[S(RANK_8), H(RANK_9)], [H(RANK_A)], [D(RANK_A)], [C(RANK_A)]], {
        eightCut: true,
      }),
      0,
      [S(RANK_8)]
    );
    assert(single.ok);
    assertEqual(single.state.field, null);
    assertEqual(single.state.turnSeat, 0);
    assert(single.events.some((e) => e.type === 'EIGHT_CUT'));

    const stair = playCards(
      makePlayingState(
        [[S(RANK_6), S(RANK_7), S(RANK_8), H(RANK_9)], [H(RANK_A)], [D(RANK_A)], [C(RANK_A)]],
        { eightCut: true, staircase: true }
      ),
      0,
      [S(RANK_6), S(RANK_7), S(RANK_8)]
    );
    assert(stair.ok);
    assertEqual(stair.state.field, null);
    assertEqual(stair.state.turnSeat, 0);
  });

  suite.test('11バック：Jで反転・革命中は相殺(XOR)・場流しで解除される', () => {
    // 通常時 J -> 反転して 3 が 2 より強くなる
    const s0 = makePlayingState(
      [[S(RANK_J), H(RANK_3)], [S(RANK_2), H(RANK_9)], [S(RANK_3), D(RANK_4)], [C(RANK_5)]],
      { elevenBack: true }
    );
    const r1 = playCards(s0, 0, [S(RANK_J)]);
    assert(r1.ok);
    assertEqual(r1.state.is11Back, true);

    const badTwo = playCards(r1.state, 1, [S(RANK_2)]);
    assertEqual(badTwo.ok, false, '11バック中は2がJより弱い');
    const okThree = playCards(passTurn(r1.state, 1).state, 2, [S(RANK_3)]);
    assert(okThree.ok, '11バック中は3がJより強い');

    // 革命中に J -> XOR で通常強さに戻る（2 が 3 より強い）
    const rev = makePlayingState(
      [[S(RANK_J), H(RANK_4)], [S(RANK_2), H(RANK_5)], [D(RANK_6)], [C(RANK_7)]],
      { revolution: true, elevenBack: true },
      { isRevolution: true }
    );
    const revJ = playCards(rev, 0, [S(RANK_J)]);
    assert(revJ.ok);
    assertEqual(revJ.state.is11Back, true);
    const twoBeatsJ = playCards(revJ.state, 1, [S(RANK_2)]);
    assert(twoBeatsJ.ok, '革命＋11バックの同時発生は通常強さへ相殺');

    // 全員パスで場流し -> is11Back は解除されるが isRevolution は維持
    let cur = twoBeatsJ.state;
    cur = passTurn(cur, 2).state;
    cur = passTurn(cur, 3).state;
    cur = passTurn(cur, 0).state;
    assertEqual(cur.field, null);
    assertEqual(cur.is11Back, false);
    assertEqual(cur.isRevolution, true);
  });

  suite.test('スペ3返し：単体ジョーカーに♠3単体が勝ち、場が流れて連続手番', () => {
    const base = makePlayingState(
      [[JOKER_ID, H(RANK_5)], [SPADE_3_ID, D(RANK_5)], [C(RANK_6)], [H(RANK_7)]],
      { spade3Return: true }
    );
    const rJ = playCards(base, 0, [JOKER_ID]);
    assert(rJ.ok);
    const rS3 = playCards(rJ.state, 1, [SPADE_3_ID]);
    assert(rS3.ok, rS3.message);
    assertEqual(rS3.state.field, null);
    assertEqual(rS3.state.turnSeat, 1);
    assert(rS3.events.some((e) => e.type === 'SPADE3_RETURN'));

    // 無効時は負ける
    const offBase = makePlayingState(
      [[JOKER_ID, H(RANK_5)], [SPADE_3_ID, D(RANK_5)], [C(RANK_6)], [H(RANK_7)]],
      { spade3Return: false }
    );
    const offJ = playCards(offBase, 0, [JOKER_ID]);
    const offFail = playCards(offJ.state, 1, [SPADE_3_ID]);
    assertEqual(offFail.ok, false);
  });

  suite.test('縛り：同スート連続で発動、ペア縛りのジョーカー補完も正しく判定', () => {
    const s0 = makePlayingState(
      [
        [S(RANK_3), H(RANK_3), C(RANK_9)],
        [S(RANK_4), H(RANK_4), D(RANK_9)],
        [S(RANK_5), D(RANK_5), C(RANK_8)],
        [S(RANK_6), JOKER_ID, H(RANK_7)],
      ],
      { bind: true }
    );
    const r1 = playCards(s0, 0, [S(RANK_3), H(RANK_3)]);
    const r2 = playCards(r1.state, 1, [S(RANK_4), H(RANK_4)]);
    assert(r2.ok);
    assertEqual(r2.state.bindState.type, BIND_TYPES.SUIT);
    assertDeepEqual(r2.state.bindState.suits, [SUITS.SPADE, SUITS.HEART]);

    const bad = playCards(r2.state, 2, [S(RANK_5), D(RANK_5)]);
    assertEqual(bad.ok, false);

    // Seat 2 パス -> Seat 3 が S6 + JK で縛り維持（JKは♥に解決）
    const r3 = playCards(passTurn(r2.state, 2).state, 3, [S(RANK_6), JOKER_ID]);
    assert(r3.ok, r3.message);
    assertEqual(r3.state.bindState.type, BIND_TYPES.SUIT);
    assertDeepEqual(r3.state.bindState.suits, [SUITS.SPADE, SUITS.HEART]);
  });

  suite.test('激縛り：同スート連番で発動し、次の指定ランク以外を拒否する', () => {
    const s0 = makePlayingState(
      [
        [S(RANK_4), H(RANK_9)],
        [S(RANK_5), H(RANK_10)],
        [S(RANK_7), S(RANK_6), D(RANK_9)],
        [C(RANK_Q)],
      ],
      { bind: true, gekiBind: true }
    );
    let cur = playCards(s0, 0, [S(RANK_4)]).state;
    cur = playCards(cur, 1, [S(RANK_5)]).state;
    assertEqual(cur.bindState.type, BIND_TYPES.GEKI);
    assertEqual(cur.bindState.expectedRank, RANK_6);

    const bad = playCards(cur, 2, [S(RANK_7)]);
    assertEqual(bad.ok, false, '激縛り中は飛び番(S7)を出せない');

    const ok = playCards(cur, 2, [S(RANK_6)]);
    assert(ok.ok, ok.message);
    assertEqual(ok.state.bindState.expectedRank, RANK_7);
  });

  suite.test('階段：K-A-2は合法、循環(A-2-3)は不可、ジョーカー両端2解釈を検出', () => {
    const rules = normalizeRules({ staircase: true });

    const validKA2 = analyzeCardSelection([S(RANK_K), S(RANK_A), S(RANK_2)], rules);
    assert(validKA2.ok, '強さ順で連続するK-A-2は合法');

    const invalidWrap = analyzeCardSelection([S(RANK_A), S(RANK_2), S(RANK_3)], rules);
    assertEqual(invalidWrap.ok, false, 'A-2-3の循環階段は不可');

    const twoWays = analyzeCardSelection([S(RANK_4), S(RANK_5), JOKER_ID], rules);
    assert(twoWays.ok);
    assertEqual(twoWays.interpretations.length, 2, '3-4-5と4-5-6の2解釈が存在');

    const disabled = validatePlay(
      [S(RANK_3), S(RANK_4), S(RANK_5)],
      [S(RANK_3), S(RANK_4), S(RANK_5)],
      null,
      null,
      normalizeRules({ staircase: false })
    );
    assertEqual(disabled.ok, false);
  });

  suite.test('5飛び：次プレイヤーをスキップし、複数枚(Stack ON)で2人飛ばす', () => {
    const s0 = makePlayingState(
      [
        [S(RANK_5), H(RANK_5), D(RANK_9)],
        [H(RANK_6)],
        [D(RANK_7)],
        [C(RANK_8)],
      ],
      { fiveSkip: true, fiveSkipStack: false }
    );
    const singleSkip = playCards(s0, 0, [S(RANK_5)]);
    assert(singleSkip.ok);
    assertEqual(singleSkip.state.turnSeat, 2, 'Seat 1 を飛ばして Seat 2');

    const stackState = makePlayingState(s0.hands, { fiveSkip: true, fiveSkipStack: true });
    const doubleSkip = playCards(stackState, 0, [S(RANK_5), H(RANK_5)]);
    assert(doubleSkip.ok);
    assertEqual(doubleSkip.state.turnSeat, 3, '5の2枚出しで2人飛ばして Seat 3');
  });

  suite.test('7渡し・10捨て：追加選択待ちへ遷移し、カード移動と正常上がりを処理', () => {
    const s7 = makePlayingState(
      [[S(RANK_7), H(RANK_3)], [D(RANK_4), C(RANK_5)], [H(RANK_6)], [D(RANK_8)]],
      { sevenPass: true }
    );
    const p7 = playCards(s7, 0, [S(RANK_7)]);
    assert(p7.ok);
    assertEqual(p7.state.phase, GAME_PHASES.WAITING_PENDING);
    const done7 = resolvePendingAction(p7.state, 0, [H(RANK_3)]);
    assert(done7.ok);
    assertEqual(done7.state.phase, GAME_PHASES.PLAYING);
    assert(done7.state.hands[1].includes(H(RANK_3)), 'Seat 1にカードが渡っている');
    assertEqual(done7.state.playerStatuses[0], PLAYER_STATUS.FINISHED, '手札0で正常上がり');

    const s10 = makePlayingState(
      [[S(RANK_10), H(RANK_3), D(RANK_4)], [D(RANK_5)], [H(RANK_6)], [C(RANK_8)]],
      { tenDiscard: true }
    );
    const p10 = playCards(s10, 0, [S(RANK_10)]);
    assert(p10.ok);
    assertEqual(p10.state.phase, GAME_PHASES.WAITING_PENDING);
    const done10 = resolvePendingAction(p10.state, 0, [H(RANK_3)]);
    assert(done10.ok);
    assert(done10.state.discardPile.includes(H(RANK_3)), '捨て札へ移動している');
    assertEqual(done10.state.hands[0].length, 1);
  });

  suite.test('9リバース：進行方向を反転させ、偶数枚(Stack ON)で元に戻る', () => {
    const s0 = makePlayingState(
      [[S(RANK_9), H(RANK_9), C(RANK_4)], [H(RANK_5)], [D(RANK_6)], [C(RANK_7)]],
      { nineReverse: true, nineReverseStack: true }
    );
    const r1 = playCards(s0, 0, [S(RANK_9)]);
    assert(r1.ok);
    assertEqual(r1.state.direction, -1);
    assertEqual(r1.state.turnSeat, 3, '逆回りでSeat 3へ');

    const r2 = playCards(s0, 0, [S(RANK_9), H(RANK_9)]);
    assert(r2.ok);
    assertEqual(r2.state.direction, 1, '偶数枚で元の正方向');
    assertEqual(r2.state.turnSeat, 1);
  });

  suite.test('都落ち：前大富豪以外が1位上がりで発動し、反則1位では不発', () => {
    const prev = [
      PLAYER_CLASSES.DAIFUGO,
      PLAYER_CLASSES.FUGO,
      PLAYER_CLASSES.HINMIN,
      PLAYER_CLASSES.DAIHINMIN,
    ];
    const s0 = makePlayingState(
      [[S(RANK_K), H(RANK_K)], [S(RANK_6)], [D(RANK_7)], [C(RANK_8)]],
      { miyakoOchi: true },
      { turnSeat: 1, prevClasses: prev }
    );
    const r = playCards(s0, 1, [S(RANK_6)]);
    assert(r.ok);
    assertEqual(r.state.playerStatuses[0], PLAYER_STATUS.MIYAKO_OCHI);
    assertEqual(r.state.hands[0].length, 0, '都落ちの手札は捨て札へ送られる');
    assertEqual(r.state.currentRanks[0], 4);

    // 反則上がりでは都落ちしない
    const foulState = makePlayingState(
      [[S(RANK_K)], [S(RANK_2)], [D(RANK_7)], [C(RANK_8)]],
      { miyakoOchi: true, foulFinish: { enabled: true, onStrongest: true } },
      { turnSeat: 1, prevClasses: prev }
    );
    const fr = playCards(foulState, 1, [S(RANK_2)]);
    assert(fr.ok);
    assertEqual(fr.state.playerStatuses[1], PLAYER_STATUS.FOUL);
    assertEqual(fr.state.playerStatuses[0], PLAYER_STATUS.ACTIVE);
  });

  suite.test('反則上がり：ジョーカー/8/スペ3/最強札を検出し、革命上がりはセーフ', () => {
    const cases = [
      { label: 'ジョーカー', hand: [JOKER_ID], field: null, rev: false, expectFoul: true },
      { label: '8切り', hand: [S(RANK_8)], field: null, rev: false, expectFoul: true },
      { label: '通常時2', hand: [S(RANK_2)], field: null, rev: false, expectFoul: true },
      { label: '革命時3', hand: [S(RANK_3)], field: null, rev: true, expectFoul: true },
      { label: '革命時2(安全)', hand: [S(RANK_2)], field: null, rev: true, expectFoul: false },
      {
        label: '3の4枚革命上がり(安全)',
        hand: [S(RANK_3), H(RANK_3), D(RANK_3), C(RANK_3)],
        field: null,
        rev: false,
        expectFoul: false,
      },
      {
        label: 'スペ3返し',
        hand: [SPADE_3_ID],
        field: {
          type: 'SINGLE',
          count: 1,
          cards: [JOKER_ID],
          resolvedCards: [{ cardId: JOKER_ID, isJoker: true, rankIndex: null, suit: null }],
          isPureJoker: true,
          isSpade3: false,
          jokerCount: 1,
          baseRank: null,
          startRank: null,
          endRank: null,
          suit: null,
          suits: [],
          strength: 13,
          owner: 1,
        },
        rev: false,
        expectFoul: true,
      },
    ];

    for (const c of cases) {
      const s = makePlayingState(
        [c.hand, [H(RANK_4)], [D(RANK_5)], [C(RANK_6)]],
        {
          revolution: true,
          eightCut: true,
          spade3Return: true,
          foulFinish: {
            enabled: true,
            onJoker: true,
            onEight: true,
            onSpade3: true,
            onStrongest: true,
          },
        },
        { isRevolution: c.rev, field: c.field }
      );
      const r = playCards(s, 0, c.hand);
      assert(r.ok, `${c.label}: ${r.message}`);
      const isFoul = r.state.playerStatuses[0] === PLAYER_STATUS.FOUL;
      assertEqual(isFoul, c.expectFoul, `${c.label}の反則判定が不一致`);
    }
  });

  suite.test('ジョーカー設定：各個別ON/OFFが正しく反映される', () => {
    const noSingle = normalizeRules({ joker: { allowAsSingle: false } });
    assertEqual(validatePlay([JOKER_ID], [JOKER_ID], null, null, noSingle).ok, false);

    const noPair = normalizeRules({ joker: { allowInPair: false } });
    assertEqual(validatePlay([S(RANK_5), JOKER_ID], [S(RANK_5), JOKER_ID], null, null, noPair).ok, false);

    const noStair = normalizeRules({ staircase: true, joker: { allowInStaircase: false } });
    assertEqual(
      validatePlay([S(RANK_4), S(RANK_5), JOKER_ID], [S(RANK_4), S(RANK_5), JOKER_ID], null, null, noStair).ok,
      false
    );

    const revWeakJoker = normalizeRules({
      revolution: true,
      joker: { jokerBeatsAllInRevolution: false },
    });
    const weakRes = analyzeCardSelection([JOKER_ID], revWeakJoker, { isRevolution: true });
    assertEqual(weakRes.interpretations[0].strength, -1);
  });

  suite.test('カード交換：2戦目で献上と返却を済ませてから進行し53枚を保持', () => {
    const base = createGameSession({ seed: 12345, roundsPerSession: 3 }).state;
    const endedRound = {
      ...base,
      phase: GAME_PHASES.ROUND_OVER,
      prevClasses: [
        PLAYER_CLASSES.DAIFUGO,
        PLAYER_CLASSES.FUGO,
        PLAYER_CLASSES.HINMIN,
        PLAYER_CLASSES.DAIHINMIN,
      ],
    };
    const r2 = startNextRound(endedRound, { seed: 67890 });
    assert(r2.ok, r2.message);
    assertEqual(r2.state.phase, GAME_PHASES.EXCHANGING);

    // 権限のない席（大貧民）の送信は拒否
    const wrongSeat = submitExchange(r2.state, 3, [r2.state.hands[3][0], r2.state.hands[3][1]]);
    assertEqual(wrongSeat.ok, false);

    // 大富豪2枚返却
    const afterDaifugo = applyAction(r2.state, {
      type: 'EXCHANGE',
      seat: 0,
      cards: r2.state.hands[0].slice(0, 2),
    });
    assert(afterDaifugo.ok, afterDaifugo.message);
    assertEqual(afterDaifugo.state.phase, GAME_PHASES.EXCHANGING);

    // 富豪1枚返却で対局開始
    const afterFugo = applyAction(afterDaifugo.state, {
      type: 'EXCHANGE',
      seat: 1,
      cards: [afterDaifugo.state.hands[1][0]],
    });
    assert(afterFugo.ok, afterFugo.message);
    assertEqual(afterFugo.state.phase, GAME_PHASES.PLAYING);
    assert(verifyDeckIntegrity(afterFugo.state.hands, 1).valid, '交換後の53枚整合性が崩れた');
  });

  // 参照漏れチェック（未使用定数を避けるための確認）
  suite.test('♦3定数と基本カードID定義が一致している', () => {
    assertEqual(DIAMOND_3_ID, D(RANK_3));
    assertEqual(SPADE_3_ID, S(RANK_3));
    assertEqual(JOKER_ID, 52);
  });

  return suite;
}
