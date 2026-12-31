import { AI_DIFFICULTIES, getCustomModels, upsertCustomModel } from '../ai/ai-manager.js';
import { DEFAULT_TRAINING_CONFIG } from '../ai/trainer.js';
import {
  listTrainingRuns,
  removeTrainingRun,
  saveModel,
  saveTrainingRun,
} from '../storage/db.js';
import { normalizeRules } from '../rules/rule-engine.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildDifficultyOptions(selectedId) {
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

function renderProgressChart(history) {
  if (!Array.isArray(history) || history.length === 0) {
    return `<div style="font-size:0.84rem;color:var(--md-on-surface-variant);text-align:center;padding:24px 8px;">学習を開始すると、世代ごとの平均順位推移グラフが表示されます。</div>`;
  }

  const w = 640;
  const h = 210;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const n = history.length;

  const xOf = (i) => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
  const yOf = (rank) => padT + ((Math.max(1, Math.min(4, rank)) - 1) / 3) * plotH;

  const bestPts = history.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.bestAvgRank).toFixed(1)}`).join(' ');
  const meanPts = history.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.meanAvgRank).toFixed(1)}`).join(' ');

  const gridLines = [1, 2, 3, 4]
    .map((r) => {
      const y = yOf(r).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="var(--md-outline-variant)" stroke-dasharray="4 4" />
        <text x="${padL - 8}" y="${Number(y) + 4}" text-anchor="end" font-size="11" fill="var(--md-on-surface-variant)">${r}位</text>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="学習推移グラフ">
      ${gridLines}
      <polyline fill="none" stroke="var(--md-on-surface-variant)" stroke-width="2" stroke-opacity="0.55" points="${meanPts}" />
      <polyline fill="none" stroke="var(--md-accent)" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round" points="${bestPts}" />
      ${history
        .map(
          (d, i) =>
            `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(d.bestAvgRank).toFixed(1)}" r="3.2" fill="var(--md-accent)" />`
        )
        .join('')}
      <text x="${w / 2}" y="${h - 6}" text-anchor="middle" font-size="11" fill="var(--md-on-surface-variant)">世代 (1 〜 ${history[n - 1].gen})</text>
    </svg>
    <div class="lab-chart-legend">
      <span><i class="legend-dot" style="background:var(--md-accent)"></i>最良平均順位（低いほど強い）</span>
      <span><i class="legend-dot" style="background:var(--md-on-surface-variant);opacity:0.6"></i>集団平均順位</span>
    </div>
  `;
}

export function renderTrainingScreen(container, ctx = {}) {
  let worker = null;
  let status = 'idle'; // idle | running | paused | completed | stopped | error
  let statusMsg = '待機中';
  let latestSnap = null;
  let runs = [];
  let activeRunId = null;

  const getRules = () => normalizeRules(ctx.getRules ? ctx.getRules() : undefined);

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker('./js/workers/training-worker.js', { type: 'module' });
    worker.addEventListener('message', async (ev) => {
      const msg = ev.data;
      if (!msg) return;

      if (msg.type === 'PROGRESS') {
        latestSnap = msg.payload;
        status = 'running';
        statusMsg = `学習中: 第 ${latestSnap.generation} / ${latestSnap.totalGenerations} 世代（${latestSnap.totalGames}戦）`;
        updateLivePanel();
        return;
      }

      if (msg.type === 'PAUSED') {
        latestSnap = msg.payload;
        status = 'paused';
        statusMsg = `一時停止中: 第 ${latestSnap.generation} / ${latestSnap.totalGenerations} 世代`;
        await persistRunSnapshot('paused');
        updateLivePanel();
        return;
      }

      if (msg.type === 'STOPPED') {
        latestSnap = msg.payload;
        status = 'stopped';
        statusMsg = `停止済み: 第 ${latestSnap.generation} 世代まで完了`;
        await persistRunSnapshot('stopped');
        updateLivePanel();
        return;
      }

      if (msg.type === 'COMPLETED') {
        latestSnap = msg.payload;
        status = 'completed';
        statusMsg = `学習完了！ 第 ${latestSnap.totalGenerations} 世代（累計 ${latestSnap.totalGames}戦）`;
        await persistRunSnapshot('completed');
        await saveBestModelToDb(true);
        updateLivePanel();
        return;
      }

      if (msg.type === 'ERROR') {
        status = 'error';
        statusMsg = `エラー: ${msg.message}`;
        updateLivePanel();
      }
    });
    return worker;
  }

  async function persistRunSnapshot(runStatus) {
    if (!latestSnap) return;
    if (!activeRunId) activeRunId = `run_${Date.now().toString(36)}`;
    const record = {
      id: activeRunId,
      modelName: latestSnap.bestModel?.name ?? 'Evo-Daifugo',
      algorithm: latestSnap.bestModel?.algorithm ?? 'GA',
      status: runStatus,
      generation: latestSnap.generation,
      totalGenerations: latestSnap.totalGenerations,
      totalGames: latestSnap.totalGames,
      bestEval: latestSnap.bestEval,
      history: latestSnap.history,
      checkpoint: latestSnap.checkpoint,
      updatedAt: new Date().toISOString(),
    };
    try {
      await saveTrainingRun(record);
      runs = await listTrainingRuns();
      renderRunsList();
    } catch (err) {
      console.error('Failed to save training run:', err);
    }
  }

  async function saveBestModelToDb(silent = false) {
    if (!latestSnap?.bestModel) return;
    try {
      await saveModel(latestSnap.bestModel);
      upsertCustomModel(latestSnap.bestModel);
      if (ctx.onModelsChanged) ctx.onModelsChanged();
      if (!silent) {
        statusMsg = `モデル「${latestSnap.bestModel.name}」を IndexedDB に保存しました。`;
        updateLivePanel();
      }
    } catch (err) {
      statusMsg = `保存エラー: ${err instanceof Error ? err.message : String(err)}`;
      updateLivePanel();
    }
  }

  function readFormConfig() {
    const val = (id) => container.querySelector(`#${id}`)?.value;
    return {
      ...DEFAULT_TRAINING_CONFIG,
      algorithm: val('tr-algo') || 'GA',
      modelName: (val('tr-name') || 'Evo-Daifugo v1').trim(),
      generations: Number(val('tr-gen')) || 10,
      populationSize: Number(val('tr-pop')) || 6,
      dealSetsPerEval: Number(val('tr-deals')) || 2,
      mutationSigma: Number(val('tr-sigma')) || 0.14,
      learningRate: Number(val('tr-lr')) || 0.04,
      opponents: [
        val('tr-opp-0') || 'Easy',
        val('tr-opp-1') || 'Normal',
        val('tr-opp-2') || 'Advanced',
      ],
      rules: getRules(),
    };
  }

  function updateLivePanel() {
    const statusEl = container.querySelector('#tr-status-text');
    const fillEl = container.querySelector('#tr-progress-fill');
    const pctEl = container.querySelector('#tr-progress-pct');
    const statsEl = container.querySelector('#tr-best-stats');
    const chartEl = container.querySelector('#tr-chart-area');

    if (statusEl) statusEl.textContent = statusMsg;

    const gen = latestSnap?.generation ?? 0;
    const total = latestSnap?.totalGenerations ?? 1;
    const pct = Math.min(100, Math.round((gen / Math.max(1, total)) * 100));
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (pctEl) pctEl.textContent = `${pct}% (${gen}/${total})`;

    if (statsEl) {
      const ev = latestSnap?.bestEval;
      statsEl.innerHTML = ev
        ? `
          <div class="model-card-stats" style="margin-top:8px;">
            <div><span>最良平均順位</span><strong>${ev.avgRank.toFixed(2)}位</strong></div>
            <div><span>1位率</span><strong>${(ev.winRate * 100).toFixed(1)}%</strong></div>
            <div><span>累計対戦数</span><strong>${latestSnap.totalGames}</strong></div>
          </div>
        `
        : '';
    }

    if (chartEl) {
      chartEl.innerHTML = renderProgressChart(latestSnap?.history ?? []);
    }

    const startBtn = container.querySelector('#tr-start');
    const pauseBtn = container.querySelector('#tr-pause');
    const resumeBtn = container.querySelector('#tr-resume');
    const stopBtn = container.querySelector('#tr-stop');
    const saveBtn = container.querySelector('#tr-save-model');

    if (startBtn) startBtn.disabled = status === 'running';
    if (pauseBtn) pauseBtn.disabled = status !== 'running';
    if (resumeBtn) resumeBtn.disabled = status !== 'paused';
    if (stopBtn) stopBtn.disabled = status !== 'running' && status !== 'paused';
    if (saveBtn) saveBtn.disabled = !latestSnap?.bestModel;
  }

  function renderRunsList() {
    const listEl = container.querySelector('#tr-runs-list');
    if (!listEl) return;
    if (runs.length === 0) {
      listEl.innerHTML = `<div style="font-size:0.84rem;color:var(--md-on-surface-variant);">保存された学習ログはまだありません。</div>`;
      return;
    }
    listEl.innerHTML = runs
      .slice(0, 12)
      .map(
        (r) => `
          <div class="run-history-item">
            <div>
              <strong>${escapeHtml(r.modelName)}</strong>
              <span style="margin-left:8px;color:var(--md-on-surface-variant);font-size:0.78rem;">
                ${escapeHtml(r.algorithm)} / 第${r.generation}/${r.totalGenerations}世代 / ${r.totalGames}戦
                ${r.bestEval ? ` / 平均${Number(r.bestEval.avgRank).toFixed(2)}位` : ''}
              </span>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-outlined btn-sm" data-action="delete-run" data-id="${escapeHtml(r.id)}">削除</button>
            </div>
          </div>
        `
      )
      .join('');

    listEl.querySelectorAll('[data-action="delete-run"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await removeTrainingRun(btn.dataset.id);
        runs = await listTrainingRuns();
        renderRunsList();
      });
    });
  }

  container.innerHTML = `
    <div class="panel">
      <h2 class="panel-title">AI Training（学習センター）</h2>
      <p style="font-size:0.86rem;color:var(--md-on-surface-variant);margin:0 0 12px;">
        完全公平（公開情報のみ・同一配牌4席ローテーション）でバックグラウンド学習を行い、強いAIモデルを育てます。
      </p>

      <div class="lab-form-grid">
        <div class="lab-field">
          <label for="tr-name">モデル名</label>
          <input id="tr-name" class="lab-input" type="text" value="Evo-Daifugo v1" maxlength="40" />
        </div>
        <div class="lab-field">
          <label for="tr-algo">学習アルゴリズム</label>
          <select id="tr-algo" class="lab-select">
            <option value="GA" selected>GA（遺伝的アルゴリズム・おすすめ）</option>
            <option value="RL">RL / ES（強化学習＋価値関数更新）</option>
          </select>
        </div>
        <div class="lab-field">
          <label for="tr-gen">世代数（1〜100）</label>
          <input id="tr-gen" class="lab-input" type="number" min="1" max="100" value="8" />
        </div>
        <div class="lab-field">
          <label for="tr-pop">集団サイズ（GA用: 4〜16）</label>
          <input id="tr-pop" class="lab-input" type="number" min="4" max="16" value="6" />
        </div>
        <div class="lab-field">
          <label for="tr-deals">評価配牌セット（1セット=4戦）</label>
          <input id="tr-deals" class="lab-input" type="number" min="1" max="8" value="2" />
        </div>
        <div class="lab-field">
          <label for="tr-sigma">変異幅 / 探索度（0.02〜0.4）</label>
          <input id="tr-sigma" class="lab-input" type="number" min="0.02" max="0.4" step="0.02" value="0.14" />
        </div>
      </div>

      <div class="lab-field" style="margin-top:12px;">
        <label>対戦相手3名（同一配牌ローテーション）</label>
        <div class="lab-opponent-row">
          <select id="tr-opp-0" class="lab-select">${buildDifficultyOptions('Easy')}</select>
          <select id="tr-opp-1" class="lab-select">${buildDifficultyOptions('Normal')}</select>
          <select id="tr-opp-2" class="lab-select">${buildDifficultyOptions('Advanced')}</select>
        </div>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;">
        <button id="tr-start" class="btn btn-primary">学習開始</button>
        <button id="tr-pause" class="btn btn-outlined" disabled>一時停止</button>
        <button id="tr-resume" class="btn btn-outlined" disabled>再開</button>
        <button id="tr-stop" class="btn btn-outlined" disabled>停止</button>
        <button id="tr-save-model" class="btn btn-outlined" disabled>最良モデルを保存</button>
      </div>

      <div class="lab-progress-wrap">
        <div class="lab-progress-head">
          <span id="tr-status-text">${escapeHtml(statusMsg)}</span>
          <span id="tr-progress-pct">0% (0/0)</span>
        </div>
        <div class="lab-progress-track">
          <div id="tr-progress-fill" class="lab-progress-fill" style="width:0%"></div>
        </div>
      </div>

      <div id="tr-best-stats"></div>
      <div id="tr-chart-area" class="lab-chart-box">${renderProgressChart([])}</div>
    </div>

    <div class="panel" style="margin-top:12px;">
      <h3 class="panel-title">保存済みの学習ログ</h3>
      <div id="tr-runs-list" class="run-history-list">読み込み中…</div>
    </div>
  `;

  container.querySelector('#tr-start')?.addEventListener('click', () => {
    const config = readFormConfig();
    activeRunId = `run_${Date.now().toString(36)}`;
    latestSnap = null;
    status = 'running';
    statusMsg = '学習Workerを起動しています…';
    updateLivePanel();
    ensureWorker().postMessage({
      type: 'START',
      config,
      customModels: getCustomModels(),
    });
  });

  container.querySelector('#tr-pause')?.addEventListener('click', () => {
    if (worker) worker.postMessage({ type: 'PAUSE' });
  });

  container.querySelector('#tr-resume')?.addEventListener('click', () => {
    status = 'running';
    statusMsg = '学習を再開しています…';
    updateLivePanel();
    if (worker) worker.postMessage({ type: 'RESUME' });
  });

  container.querySelector('#tr-stop')?.addEventListener('click', () => {
    if (worker) worker.postMessage({ type: 'STOP' });
  });

  container.querySelector('#tr-save-model')?.addEventListener('click', () => {
    saveBestModelToDb(false);
  });

  listTrainingRuns()
    .then((arr) => {
      runs = arr;
      renderRunsList();
    })
    .catch(() => {
      runs = [];
      renderRunsList();
    });

  return () => {
    if (worker) {
      worker.terminate();
      worker = null;
    }
  };
}
