import {
  MODEL_WEIGHT_SPECS,
  cloneModelRecord,
  createModelRecord,
  generateModelId,
} from '../ai/model-agent.js';
import {
  registerCustomModels,
} from '../ai/ai-manager.js';
import {
  clearAllStores,
  exportAllData,
  getStorageCounts,
  importAllData,
  listModels,
  removeModel,
  saveModel,
  validateModelPayload,
} from '../storage/db.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadJsonFile(filename, dataObj) {
  const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function renderModelsScreen(container, ctx = {}) {
  let models = [];
  let selectedId = null;
  let feedback = '';

  async function reload() {
    models = await listModels();
    registerCustomModels(models);
    if (ctx.onModelsChanged) ctx.onModelsChanged();
    const counts = await getStorageCounts().catch(() => ({
      models: models.length,
      trainingRuns: 0,
      tournaments: 0,
      matchRecords: 0,
    }));
    renderContent(counts);
  }

  function renderWeightDetail(model) {
    if (!model) return '';
    const rows = MODEL_WEIGHT_SPECS.map(
      (s) => `
        <div class="weight-row">
          <span>${escapeHtml(s.labelJa)}</span>
          <span>${Number(model.weights?.[s.key] ?? s.defaultValue)}</span>
        </div>
      `
    ).join('');
    return `
      <div class="panel" style="margin-top:12px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <h3 class="panel-title" style="margin:0;">重み詳細: ${escapeHtml(model.name)}</h3>
          <button id="md-close-detail" class="btn btn-outlined btn-sm">閉じる</button>
        </div>
        <div class="weight-grid">${rows}</div>
      </div>
    `;
  }

  function renderContent(counts) {
    const selectedModel = models.find((m) => m.id === selectedId) ?? null;

    container.innerHTML = `
      <div class="panel">
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
          <div>
            <h2 class="panel-title" style="margin:0;">AI Models（モデル管理）</h2>
            <div style="font-size:0.8rem;color:var(--md-on-surface-variant);margin-top:4px;">
              モデル ${counts.models}件 / 学習ログ ${counts.trainingRuns}件 / 大会 ${counts.tournaments}件
            </div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">
            <button id="md-create-default" class="btn btn-primary btn-sm">新規モデル作成</button>
            <label class="btn btn-outlined btn-sm" style="cursor:pointer;">
              モデルJSON読込
              <input id="md-import-model" type="file" class="file-input-hidden" />
            </label>
          </div>
        </div>
        ${feedback ? `<div style="margin-top:10px;padding:8px 12px;border-radius:var(--radius-sm);background:var(--md-surface-container-high);font-size:0.84rem;font-weight:600;">${escapeHtml(feedback)}</div>` : ''}
      </div>

      <div style="margin-top:12px;" class="model-grid">
        ${
          models.length === 0
            ? `<div class="panel" style="grid-column:1/-1;font-size:0.86rem;color:var(--md-on-surface-variant);">保存されたAIモデルはまだありません。「AI Training」で学習するか、「新規モデル作成」から追加してください。</div>`
            : models
                .map((m) => {
                  const ev = m.baselineEval;
                  return `
                    <div class="model-card">
                      <div class="model-card-header">
                        <div>
                          <div class="model-card-title">${escapeHtml(m.name)}</div>
                          <div class="model-card-meta" style="color:var(--md-on-surface-variant);margin-top:2px;">
                            <span>${escapeHtml(m.algorithm)}</span>
                            <span>・G${m.generation ?? 0}</span>
                            <span>・${m.episodesTrained ?? 0}戦</span>
                          </div>
                        </div>
                      </div>
                      <div class="model-card-stats">
                        <div><span>平均順位</span><strong>${ev?.avgRank != null ? `${Number(ev.avgRank).toFixed(2)}位` : '—'}</strong></div>
                        <div><span>1位率</span><strong>${ev?.winRate != null ? `${(Number(ev.winRate) * 100).toFixed(1)}%` : '—'}</strong></div>
                        <div><span>4位率</span><strong>${ev?.lastRate != null ? `${(Number(ev.lastRate) * 100).toFixed(1)}%` : '—'}</strong></div>
                      </div>
                      <div class="model-card-actions">
                        <button class="btn btn-outlined btn-sm" data-act="detail" data-id="${escapeHtml(m.id)}">重み確認</button>
                        <button class="btn btn-outlined btn-sm" data-act="rename" data-id="${escapeHtml(m.id)}">名前変更</button>
                        <button class="btn btn-outlined btn-sm" data-act="dup" data-id="${escapeHtml(m.id)}">複製</button>
                        <button class="btn btn-outlined btn-sm" data-act="export" data-id="${escapeHtml(m.id)}">JSON保存</button>
                        <button class="btn btn-outlined btn-sm" data-act="delete" data-id="${escapeHtml(m.id)}">削除</button>
                      </div>
                    </div>
                  `;
                })
                .join('')
        }
      </div>

      ${renderWeightDetail(selectedModel)}

      <div class="panel" style="margin-top:12px;">
        <h3 class="panel-title">データバックアップ（IndexedDB）</h3>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <button id="bk-export-all" class="btn btn-outlined btn-sm">全データJSON書き出し</button>
          <label class="btn btn-outlined btn-sm" style="cursor:pointer;">
            全データJSON復元（追加統合）
            <input id="bk-import-all" type="file" class="file-input-hidden" />
          </label>
          <button id="bk-clear-all" class="btn btn-outlined btn-sm">全データ初期化</button>
        </div>
      </div>
    `;

    container.querySelector('#md-close-detail')?.addEventListener('click', () => {
      selectedId = null;
      renderContent(counts);
    });

    container.querySelector('#md-create-default')?.addEventListener('click', async () => {
      const m = createModelRecord({
        name: `Custom AI ${models.length + 1}`,
        algorithm: 'MANUAL',
        notes: '基準重みから作成',
      });
      await saveModel(m);
      feedback = `モデル「${m.name}」を作成しました。`;
      await reload();
    });

    container.querySelector('#md-import-model')?.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const check = validateModelPayload(parsed);
        if (!check.ok) {
          feedback = `読み込み拒否: ${check.error}`;
        } else {
          const imported = cloneModelRecord(check.model, { id: generateModelId() });
          await saveModel(imported);
          feedback = `モデル「${imported.name}」を読み込みました。`;
        }
      } catch {
        feedback = '読み込み拒否: JSONファイルとして解析できませんでした。';
      }
      await reload();
    });

    container.querySelector('#bk-export-all')?.addEventListener('click', async () => {
      const payload = await exportAllData();
      downloadJsonFile(`daifugo-ai-lab-backup-${new Date().toISOString().slice(0, 10)}.json`, payload);
      feedback = '全データバックアップを書き出しました。';
      renderContent(counts);
    });

    container.querySelector('#bk-import-all')?.addEventListener('change', async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const res = await importAllData(parsed, 'merge');
        feedback = res.ok
          ? `復元完了: モデル${res.counts.models} / ログ${res.counts.trainingRuns} / 大会${res.counts.tournaments}`
          : `復元拒否: ${res.error}`;
      } catch {
        feedback = '復元拒否: JSONファイルとして解析できませんでした。';
      }
      await reload();
    });

    container.querySelector('#bk-clear-all')?.addEventListener('click', async () => {
      if (!window.confirm('IndexedDB の全データ（モデル・学習ログ・大会記録）を削除しますか？')) return;
      await clearAllStores();
      selectedId = null;
      feedback = 'すべての保存データを初期化しました。';
      await reload();
    });

    container.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const act = btn.dataset.act;
        const target = models.find((m) => m.id === id);
        if (!target) return;

        if (act === 'detail') {
          selectedId = id;
          renderContent(counts);
        } else if (act === 'rename') {
          const nextName = window.prompt('新しいモデル名を入力してください', target.name);
          if (nextName && nextName.trim()) {
            await saveModel(cloneModelRecord(target, { name: nextName.trim() }));
            feedback = `名前を「${nextName.trim()}」に変更しました。`;
            await reload();
          }
        } else if (act === 'dup') {
          const copy = cloneModelRecord(target, {
            id: generateModelId(),
            name: `${target.name} (Copy)`,
          });
          await saveModel(copy);
          feedback = `モデルを複製しました: ${copy.name}`;
          await reload();
        } else if (act === 'export') {
          downloadJsonFile(`model-${target.id}.json`, target);
          feedback = `「${target.name}」のJSONを保存しました。`;
          renderContent(counts);
        } else if (act === 'delete') {
          if (!window.confirm(`「${target.name}」を削除しますか？`)) return;
          await removeModel(target.id);
          if (selectedId === target.id) selectedId = null;
          feedback = `「${target.name}」を削除しました。`;
          await reload();
        }
      });
    });
  }

  reload();
  return () => {};
}
