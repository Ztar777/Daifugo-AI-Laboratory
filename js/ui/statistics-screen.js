import { listMatchRecords, listModels, listTournaments, listTrainingRuns } from '../storage/db.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAiWinChart(aiRows) {
  if (!aiRows.length) {
    return `<div style="font-size:0.84rem;color:var(--md-on-surface-variant);text-align:center;padding:24px 8px;">「Tournament」を実行すると、AI別の平均順位・1位率比較グラフが表示されます。</div>`;
  }
  const top = aiRows.slice(0, 8);
  const w = 640;
  const rowH = 34;
  const h = 24 + top.length * rowH;
  const labelW = 190;
  const barMaxW = w - labelW - 76;

  const bars = top
    .map((r, i) => {
      const y = 14 + i * rowH;
      const bw = Math.max(4, Math.round(r.winRate * barMaxW));
      return `
        <text x="8" y="${y + 16}" font-size="12" fill="var(--md-on-surface)">${escapeHtml(r.name.slice(0, 18))}</text>
        <rect x="${labelW}" y="${y + 4}" width="${barMaxW}" height="16" rx="8" fill="var(--md-surface-container-high)" />
        <rect x="${labelW}" y="${y + 4}" width="${bw}" height="16" rx="8" fill="var(--md-accent)" />
        <text x="${labelW + barMaxW + 8}" y="${y + 16}" font-size="11" font-weight="700" fill="var(--md-on-surface-variant)">${(r.winRate * 100).toFixed(1)}%</text>
      `;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="AI別1位率比較">${bars}</svg>`;
}

export function renderStatisticsScreen(container) {
  container.innerHTML = `<div class="panel">統計データを集計しています…</div>`;

  Promise.all([
    listModels().catch(() => []),
    listTrainingRuns().catch(() => []),
    listTournaments().catch(() => []),
    listMatchRecords().catch(() => []),
  ]).then(([models, runs, tournaments, matches]) => {
    const totalTourneyGames = tournaments.reduce((s, t) => s + Number(t.totalGames || 0), 0);
    const totalTrainGames = runs.reduce((s, r) => s + Number(r.totalGames || 0), 0);

    // 大会データからAIごとの通算成績を集計
    const aggMap = new Map();
    for (const t of tournaments) {
      for (const st of t.standings ?? []) {
        const key = st.id || st.name;
        const cur = aggMap.get(key) ?? {
          name: st.name || key,
          games: 0,
          rankSum: 0,
          wins: 0,
          lasts: 0,
        };
        const g = Number(st.games || 0);
        cur.games += g;
        cur.rankSum += Number(st.avgRank || 2.5) * g;
        cur.wins += Number(st.winRate || 0) * g;
        cur.lasts += Number(st.lastRate || 0) * g;
        aggMap.set(key, cur);
      }
    }

    const aiRows = Array.from(aggMap.values())
      .filter((a) => a.games > 0)
      .map((a) => ({
        name: a.name,
        games: a.games,
        avgRank: a.rankSum / a.games,
        winRate: a.wins / a.games,
        lastRate: a.lasts / a.games,
      }))
      .sort((a, b) => a.avgRank - b.avgRank || b.winRate - a.winRate);

    const tableRows = aiRows
      .map(
        (r, i) => `
          <tr>
            <td>${i + 1}</td>
            <td><strong>${escapeHtml(r.name)}</strong></td>
            <td>${r.avgRank.toFixed(2)}位</td>
            <td>${(r.winRate * 100).toFixed(1)}%</td>
            <td>${(r.lastRate * 100).toFixed(1)}%</td>
            <td>${r.games}</td>
          </tr>
        `
      )
      .join('');

    container.innerHTML = `
      <div class="panel">
        <h2 class="panel-title">Statistics（長期統計ダッシュボード）</h2>
        <div class="model-card-stats" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr));margin-top:8px;">
          <div><span>育成モデル</span><strong>${models.length}</strong></div>
          <div><span>学習総対戦数</span><strong>${totalTrainGames}</strong></div>
          <div><span>大会総対戦数</span><strong>${totalTourneyGames}</strong></div>
          <div><span>保存分析ログ</span><strong>${matches.length}</strong></div>
        </div>
      </div>

      <div class="panel" style="margin-top:12px;">
        <h3 class="panel-title">AI別 1位率比較（大会通算）</h3>
        <div class="lab-chart-box">${renderAiWinChart(aiRows)}</div>
      </div>

      <div class="panel" style="margin-top:12px;">
        <h3 class="panel-title">通算ランキング（公平ローテーション大会）</h3>
        ${
          tableRows
            ? `
              <div class="table-scroll">
                <table class="data-table">
                  <thead><tr><th>#</th><th>AI</th><th>平均順位</th><th>1位率</th><th>4位率</th><th>試合数</th></tr></thead>
                  <tbody>${tableRows}</tbody>
                </table>
              </div>
            `
            : `<div style="font-size:0.84rem;color:var(--md-on-surface-variant);">まだ大会データがありません。「Tournament」を実行するとここにランキングが蓄積されます。</div>`
        }
      </div>
    `;
  });

  return () => {};
}
