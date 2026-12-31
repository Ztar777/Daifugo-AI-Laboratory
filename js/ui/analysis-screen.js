import { analyzeMatchRecord, buildDemoMatchRecord } from '../analysis/match-analyzer.js';
import { listMatchRecords, listTournaments, saveMatchRecord } from '../storage/db.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderAnalysisScreen(container, ctx = {}) {
  let records = [];
  let selectedId = null;
  let tourneyCount = 0;

  function renderReport(report) {
    if (!report) {
      return `<div class="panel" style="font-size:0.86rem;color:var(--md-on-surface-variant);">分析する対戦記録を選択するか、「サンプルログを生成して分析」を押してください。</div>`;
    }

    const playersRows = report.players
      .map(
        (p) => `
          <tr>
            <td><strong>${escapeHtml(p.name)}</strong></td>
            <td>${p.rank}位</td>
            <td>${Number.isFinite(p.avgStrengthPlayed) ? p.avgStrengthPlayed.toFixed(1) : '—'}</td>
          </tr>
        `
      )
      .join('');

    const chaptersHtml = report.chapters
      .map(
        (ch) => `
          <div style="padding:12px 0;border-bottom:1px solid var(--md-outline-variant);">
            <div style="font-weight:800;font-size:0.95rem;margin-bottom:4px;">${ch.num}. ${escapeHtml(ch.title)}</div>
            <div style="font-size:0.88rem;line-height:1.6;color:var(--md-on-surface);">${escapeHtml(ch.body)}</div>
          </div>
        `
      )
      .join('');

    return `
      <div class="panel" style="margin-top:12px;">
        <div class="model-card-stats" style="margin-bottom:12px;">
          <div><span>総合スコア</span><strong>${report.score}点</strong></div>
          <div><span>評価ランク</span><strong>${escapeHtml(report.grade)}</strong></div>
          <div><span>パス率</span><strong>${(report.passRate * 100).toFixed(1)}%</strong></div>
        </div>
        ${
          playersRows
            ? `<div class="table-scroll" style="margin-bottom:12px;">
                <table class="data-table">
                  <thead><tr><th>プレイヤー</th><th>順位</th><th>平均提出強さ</th></tr></thead>
                  <tbody>${playersRows}</tbody>
                </table>
              </div>`
            : ''
        }
        <h3 class="panel-title" style="margin-top:8px;">7章構成・自動レビュー</h3>
        ${chaptersHtml}
      </div>
    `;
  }

  function renderView() {
    const selectedRecord = records.find((r) => r.id === selectedId) ?? records[0] ?? null;
    if (selectedRecord && !selectedId) selectedId = selectedRecord.id;
    const report = selectedRecord ? analyzeMatchRecord(selectedRecord) : null;

    container.innerHTML = `
      <div class="panel">
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
          <div>
            <h2 class="panel-title" style="margin:0;">Match Analysis（対戦分析・レビュー）</h2>
            <div style="font-size:0.8rem;color:var(--md-on-surface-variant);margin-top:4px;">
              保存済み対戦ログ ${records.length}件 / 大会記録 ${tourneyCount}件（完全ローカル生成）
            </div>
          </div>
          <button id="an-gen-demo" class="btn btn-primary btn-sm">サンプルログを生成して分析</button>
        </div>

        ${
          records.length > 0
            ? `
              <div class="lab-field" style="margin-top:12px;">
                <label for="an-select">分析対象の対戦ログ</label>
                <select id="an-select" class="lab-select">
                  ${records
                    .map((r, i) => {
                      const dt = r.playedAt ? String(r.playedAt).slice(0, 16).replace('T', ' ') : '';
                      const myRank = r.finalRanks?.[r.mySeat ?? 0] ?? '-';
                      return `<option value="${escapeHtml(r.id)}" ${r.id === selectedId ? 'selected' : ''}>#${i + 1} ${escapeHtml(dt)}（あなた: ${myRank}位 / ${r.turnCount ?? 0}手）</option>`;
                    })
                    .join('')}
                </select>
              </div>
            `
            : ''
        }
      </div>

      ${renderReport(report)}
    `;

    container.querySelector('#an-select')?.addEventListener('change', (ev) => {
      selectedId = ev.target.value;
      renderView();
    });

    container.querySelector('#an-gen-demo')?.addEventListener('click', async () => {
      const demo = buildDemoMatchRecord(ctx.getRules ? ctx.getRules() : undefined);
      await saveMatchRecord(demo);
      records = await listMatchRecords();
      selectedId = demo.id;
      renderView();
    });
  }

  Promise.all([
    listMatchRecords().catch(() => []),
    listTournaments().catch(() => []),
  ]).then(([recs, tns]) => {
    records = recs;
    tourneyCount = tns.length;
    renderView();
  });

  return () => {};
}
