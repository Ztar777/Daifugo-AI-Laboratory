import { AI_DIFFICULTIES, getCustomModels } from '../ai/ai-manager.js';
import { participantFromId, runDuplicateDealSet } from '../ai/sim-runner.js';
import { normalizeRules } from '../rules/rule-engine.js';
import { listTournaments, removeTournament, saveTournament } from '../storage/db.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSeatOptions(selectedId) {
  const builtin = AI_DIFFICULTIES.map(
    (d) => `<option value="${escapeHtml(d.id)}" ${d.id === selectedId ? 'selected' : ''}>Lv${d.level} ${escapeHtml(d.labelJa)}</option>`
  ).join('');
  const custom = getCustomModels()
    .map((m) => {
      const id = `model:${m.id}`;
      return `<option value="${escapeHtml(id)}" ${id === selectedId ? 'selected' : ''}>AI: ${escapeHtml(m.name)} (G${m.generation ?? 0})</option>`;
    })
    .join('');
  return builtin + (custom ? `<optgroup label="育成モデル">${custom}</optgroup>` : '');
}

export function renderTournamentScreen(container, ctx = {}) {
  let tournaments = [];
  let running = false;
  let lastResult = null;
  let statusText = '4席を選んで開始してください（1セット＝同一配牌4戦）。';

  const getRules = () => normalizeRules(ctx.getRules ? ctx.getRules() : undefined);

  function renderResultsTable(res) {
    if (!res) return '';
    const rows = res.standings
      .map(
        (s, idx) => `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHtml(s.name)}</strong></td>
            <td>${s.avgRank.toFixed(2)}位</td>
            <td>${(s.winRate * 100).toFixed(1)}%</td>
            <td>${(s.lastRate * 100).toFixed(1)}%</td>
            <td>${s.games}</td>
          </tr>
        `
      )
      .join('');
    return `
      <div class="table-scroll" style="margin-top:12px;">
        <table class="data-table">
          <thead>
            <tr><th>#</th><th>AI</th><th>平均順位</th><th>1位率</th><th>4位率</th><th>試合数</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderHistoryList() {
    const el = container.querySelector('#tn-history-list');
    if (!el) return;
    if (tournaments.length === 0) {
      el.innerHTML = `<div style="font-size:0.84rem;color:var(--md-on-surface-variant);">大会履歴はまだありません。</div>`;
      return;
    }
    el.innerHTML = tournaments
      .slice(0, 10)
      .map((t) => {
        const champ = t.standings?.[0];
        return `
          <div class="run-history-item">
            <div>
              <strong>優勝: ${escapeHtml(champ?.name ?? '—')}</strong>
              <span style="margin-left:8px;font-size:0.78rem;color:var(--md-on-surface-variant);">
                平均${champ ? champ.avgRank.toFixed(2) : '-'}位 / 計${t.totalGames}戦
              </span>
            </div>
            <button class="btn btn-outlined btn-sm" data-del-tn="${escapeHtml(t.id)}">削除</button>
          </div>
        `;
      })
      .join('');

    el.querySelectorAll('[data-del-tn]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await removeTournament(btn.dataset.delTn);
        tournaments = await listTournaments();
        renderHistoryList();
      });
    });
  }

  container.innerHTML = `
    <div class="panel">
      <h2 class="panel-title">Tournament（公平ローテーション大会）</h2>
      <p style="font-size:0.86rem;color:var(--md-on-surface-variant);margin:0 0 12px;">
        同じ配牌を4席すべて入れ替えて対戦させ、配牌運を極力なくした公平比較を行います。
      </p>

      <div class="tourney-seats-grid">
        <div class="lab-field"><label for="tn-s0">席1</label><select id="tn-s0" class="lab-select">${buildSeatOptions('Easy')}</select></div>
        <div class="lab-field"><label for="tn-s1">席2</label><select id="tn-s1" class="lab-select">${buildSeatOptions('Normal')}</select></div>
        <div class="lab-field"><label for="tn-s2">席3</label><select id="tn-s2" class="lab-select">${buildSeatOptions('Advanced')}</select></div>
        <div class="lab-field"><label for="tn-s3">席4</label><select id="tn-s3" class="lab-select">${buildSeatOptions('Hard')}</select></div>
      </div>

      <div class="lab-form-grid" style="margin-top:12px;">
        <div class="lab-field">
          <label for="tn-sets">配牌セット数（1セット=4戦）</label>
          <input id="tn-sets" class="lab-input" type="number" min="1" max="20" value="3" />
        </div>
        <div class="lab-field" style="justify-content:flex-end;">
          <button id="tn-run" class="btn btn-primary" style="min-height:44px;">大会を実行</button>
        </div>
      </div>

      <div id="tn-status" style="margin-top:12px;font-size:0.86rem;font-weight:700;">${escapeHtml(statusText)}</div>
      <div id="tn-result-area"></div>
    </div>

    <div class="panel" style="margin-top:12px;">
      <h3 class="panel-title">保存済みの大会記録</h3>
      <div id="tn-history-list" class="run-history-list">読み込み中…</div>
    </div>
  `;

  container.querySelector('#tn-run')?.addEventListener('click', () => {
    if (running) return;
    running = true;
    const runBtn = container.querySelector('#tn-run');
    const stEl = container.querySelector('#tn-status');
    const resEl = container.querySelector('#tn-result-area');
    if (runBtn) runBtn.disabled = true;

    const ids = [0, 1, 2, 3].map((i) => container.querySelector(`#tn-s${i}`)?.value || 'Easy');
    const sets = Math.max(1, Math.min(20, Number(container.querySelector('#tn-sets')?.value) || 3));
    const participants = ids.map(participantFromId);
    const agg = participants.map((p) => ({
      id: p.id,
      name: p.name,
      totalRank: 0,
      wins: 0,
      lasts: 0,
      games: 0,
    }));

    const rules = getRules();
    const baseSeed = (Date.now() & 0x7fffffff) || 1;
    let cur = 0;

    function stepSet() {
      if (cur >= sets) {
        const standings = agg
          .map((a) => ({
            id: a.id,
            name: a.name,
            games: a.games,
            avgRank: a.games > 0 ? a.totalRank / a.games : 4,
            winRate: a.games > 0 ? a.wins / a.games : 0,
            lastRate: a.games > 0 ? a.lasts / a.games : 0,
          }))
          .sort((a, b) => a.avgRank - b.avgRank || b.winRate - a.winRate);

        lastResult = {
          id: `tn_${Date.now().toString(36)}`,
          totalGames: sets * 4,
          standings,
          createdAt: new Date().toISOString(),
        };
        if (stEl) stEl.textContent = `完了！（計 ${sets * 4}戦）`;
        if (resEl) resEl.innerHTML = renderResultsTable(lastResult);
        if (runBtn) runBtn.disabled = false;
        running = false;

        saveTournament(lastResult)
          .then(() => listTournaments())
          .then((arr) => {
            tournaments = arr;
            renderHistoryList();
          })
          .catch(() => {});
        return;
      }

      if (stEl) stEl.textContent = `実行中… ${cur + 1} / ${sets} セット（${(cur + 1) * 4}戦）`;
      setTimeout(() => {
        const stats = runDuplicateDealSet({
          participants4: participants,
          rules,
          seed: (baseSeed + cur * 9973) >>> 0,
          verifyFairness: cur === 0,
        });
        for (let i = 0; i < 4; i += 1) {
          agg[i].totalRank += stats[i].totalRank;
          agg[i].wins += stats[i].wins;
          agg[i].lasts += stats[i].lasts;
          agg[i].games += stats[i].ranks.length;
        }
        cur += 1;
        stepSet();
      }, 0);
    }

    stepSet();
  });

  listTournaments()
    .then((arr) => {
      tournaments = arr;
      renderHistoryList();
    })
    .catch(() => {
      tournaments = [];
      renderHistoryList();
    });

  return () => {};
}
