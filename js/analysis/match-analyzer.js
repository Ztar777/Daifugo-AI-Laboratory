/**
 * 公開情報ベースの大富豪マッチ分析エンジン（外部APIなし・完全ローカル）
 */

export function buildDemoMatchRecord(rules) {
  return {
    id: `demo_${Date.now().toString(36)}`,
    playedAt: new Date().toISOString(),
    source: 'sample',
    playerCount: 4,
    mySeat: 0,
    finalRanks: [2, 1, 4, 3],
    turnCount: 38,
    summary: {
      totalPlays: 11,
      totalPasses: 4,
      eightCuts: 1,
      revolutions: 0,
      spade3Returns: 0,
      jokerPlays: 1,
      pairPlays: 2,
      staircasePlays: 0,
      foulFinishes: 0,
      lateEndgameBlocks: 1,
      missedOpportunities: 1,
    },
    rulesSummary: {
      revolution: Boolean(rules?.revolution),
      eightCut: Boolean(rules?.eightCut),
      bind: Boolean(rules?.bind),
      spade3Return: Boolean(rules?.spade3Return),
    },
    players: [
      { seat: 0, name: 'あなた', rank: 2, avgStrengthPlayed: 6.4 },
      { seat: 1, name: 'CPU 1 (Hard)', rank: 1, avgStrengthPlayed: 5.9 },
      { seat: 2, name: 'CPU 2 (Normal)', rank: 4, avgStrengthPlayed: 7.8 },
      { seat: 3, name: 'CPU 3 (Advanced)', rank: 3, avgStrengthPlayed: 7.1 },
    ],
  };
}

export function analyzeMatchRecord(record) {
  if (!record || typeof record !== 'object') {
    return null;
  }

  const s = record.summary ?? {};
  const totalPlays = Number(s.totalPlays ?? 0);
  const totalPasses = Number(s.totalPasses ?? 0);
  const totalTurns = Math.max(1, totalPlays + totalPasses);
  const passRate = totalPasses / totalTurns;

  const myRank = Number(record.finalRanks?.[record.mySeat ?? 0] ?? 4);
  const eightCuts = Number(s.eightCuts ?? 0);
  const revolutions = Number(s.revolutions ?? 0);
  const spade3Returns = Number(s.spade3Returns ?? 0);
  const jokerPlays = Number(s.jokerPlays ?? 0);
  const pairPlays = Number(s.pairPlays ?? 0);
  const staircasePlays = Number(s.staircasePlays ?? 0);
  const foulFinishes = Number(s.foulFinishes ?? 0);
  const blocks = Number(s.lateEndgameBlocks ?? 0);
  const missed = Number(s.missedOpportunities ?? 0);

  // 簡易総合スコア (0〜100)
  let score = 70;
  if (myRank === 1) score += 16;
  else if (myRank === 2) score += 8;
  else if (myRank === 4) score -= 12;

  score += Math.min(8, eightCuts * 3);
  score += Math.min(8, pairPlays * 2.5 + staircasePlays * 4);
  score += Math.min(6, blocks * 3);
  score -= foulFinishes * 15;
  score -= Math.min(10, missed * 4);
  if (passRate > 0.45) score -= 6;
  score = Math.max(20, Math.min(99, Math.round(score)));

  const grade =
    score >= 90 ? 'S' : score >= 80 ? 'A' : score >= 68 ? 'B' : score >= 55 ? 'C' : 'D';

  const chapters = [
    {
      num: 1,
      title: '総評・結果サマリー',
      body: `最終順位は ${myRank}位（総手数 ${record.turnCount ?? 0}手）でした。公開行動ログから算出した合理性スコアは ${score}点（評価 ${grade}）です。${
        myRank <= 2
          ? '上位フィニッシュに結びつく安定した手番管理ができています。'
          : '中盤以降のリード維持と強札の温存バランスに改善の余地があります。'
      }`,
    },
    {
      num: 2,
      title: 'パス頻度・温存バランス',
      body: `自分の提出 ${totalPlays}回 に対しパスは ${totalPasses}回（パス率 ${(passRate * 100).toFixed(1)}%）でした。${
        passRate < 0.15
          ? '積極的に場へ出る攻めの姿勢が目立ちます。序盤の強札消費に注意するとさらに安定します。'
          : passRate > 0.42
            ? '慎重に温存する傾向があります。相手が残り3枚以下になったら早めに阻止へ回るのが効果的です。'
            : '提出と温存のバランスが良好です。'
      }`,
    },
    {
      num: 3,
      title: 'ペア・階段（手数削減）の活用',
      body: `複数枚出しはペア・トリプル系 ${pairPlays}回、階段 ${staircasePlays}回 でした。${
        pairPlays + staircasePlays >= 2
          ? '手札構造を崩さず効率よく残手数を減らせており、非常に合理的です。'
          : '単体出しが多めでした。リード時にペア・階段を優先して吐くと終盤の勝ち筋が太くなります。'
      }`,
    },
    {
      num: 4,
      title: '特殊ルール・制圧札の運用',
      body: `8切り ${eightCuts}回、革命 ${revolutions}回、スペ3返し ${spade3Returns}回、ジョーカー使用 ${jokerPlays}回 を記録しました。${
        foulFinishes > 0
          ? '反則上がりが発生しているため、残り1〜2枚での禁止札処理（先に消費する手順）を最優先で意識しましょう。'
          : '反則上がりのない堅実なフィニッシュ管理ができています。'
      }`,
    },
    {
      num: 5,
      title: '終盤の阻止行動',
      body: `相手リーチ局面での阻止行動は ${blocks}回 でした。大富豪では自分が上がるだけでなく、相手の確定上がりを8切りや強札で一度止めるだけで順位期待値が大きく改善します。`,
    },
    {
      num: 6,
      title: '改善ポイント',
      body:
        missed > 0
          ? `より低い強さで場を流せた場面や、ペアを温存できた可能性のある場面が ${missed}箇所 検出されました。特に親番での強札消費を控えることで終盤の決定力が上がります。`
          : '大きな判断ミスは検出されませんでした。さらに勝率を伸ばすなら、未出のジョーカーとA/2の枚数カウントを意識してみてください。',
    },
    {
      num: 7,
      title: '次の対局に向けたアクション',
      body: `1) AI Training で育てたモデルを「Tournament」で同一配牌比較し、自分の苦手ルールでの立ち回りを観察する。 2) Settings で CPU を Hard〜Master 以上に引き上げて終盤の阻止速度を鍛える。`,
    },
  ];

  return {
    recordId: record.id,
    score,
    grade,
    myRank,
    passRate,
    totalPlays,
    totalPasses,
    chapters,
    players: Array.isArray(record.players) ? record.players : [],
  };
}
