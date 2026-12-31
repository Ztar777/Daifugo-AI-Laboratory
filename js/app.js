import { CLASS_LABELS_JA } from './core/constants.js';
import { getDifficultyInfo } from './ai/ai-manager.js';
import { DEFAULT_RULES, normalizeRules } from './rules/rule-engine.js';
import { getIconSvg } from './ui/components/icons.js';
import { createGameScreen } from './ui/game-screen.js';
import { ROUTES, createRouter } from './ui/router.js';
import { createSettingsScreen } from './ui/settings-screen.js';

const STORAGE_PREFIX = 'daifugo-ai-lab:v1:';
const KEYS = Object.freeze({
  theme: `${STORAGE_PREFIX}theme`,
  rules: `${STORAGE_PREFIX}rules`,
  cpu: `${STORAGE_PREFIX}cpu`,
  prefs: `${STORAGE_PREFIX}prefs`,
});

const DEFAULT_CPU = ['Easy', 'Easy', 'Beginner'];
const DEFAULT_UI_PREFS = {
  handLayout: 'fan',
  autoSort: true,
  cpuDelayMs: 650,
};

const PLANNED_DETAILS = Object.freeze({
  training: {
    title: 'AI Training Center（Phase 4 実装予定）',
    desc: 'Web Worker を使ってブラウザ操作を固めずにCPU同士を自己対戦・世代交代させます。',
    bullets: [
      'Self-Play（同一配牌4席ローテーション）による公平な検証',
      '遺伝的アルゴリズム（GA）による評価重みの世代最適化',
      '軽量強化学習（線形価値関数のTD/モンテカルロ更新）',
      '開始・一時停止・再開・中止と進捗チェックポイント保存',
    ],
  },
  tournament: {
    title: 'Tournament（Phase 4〜5 実装予定）',
    desc: '難易度別CPUや育成済みAIモデルを総当たりで対戦させて順位表を作成します。',
    bullets: [
      'モデル・難易度の組み合わせ指定',
      'Duplicate Deal（同配牌席順入れ替え）による公平な勝敗測定',
      '平均順位・1位率・最下位率の比較表',
    ],
  },
  analysis: {
    title: 'Match Analysis & Review（Phase 5 実装予定）',
    desc: '対戦ログから判断の合理性を評価し、外部APIなしで日本語レビューを自動生成します。',
    bullets: [
      'その時点で利用可能だった公開情報だけに基づく判断評価',
      'パス頻度・カード温存・革命判断・阻止行動の傾向分析',
      '実ログ事実のみに基づいた7章構成の振り返りレポート',
    ],
  },
  statistics: {
    title: 'Statistics（Phase 5 実装予定）',
    desc: 'IndexedDBに蓄積した対戦履歴と学習世代データをSVGグラフで可視化します。',
    bullets: [
      '勝率・平均順位の長期推移グラフ',
      'CPU別・AIモデル別の成績比較',
      '革命成功率・特殊カード使用率の集計',
    ],
  },
  models: {
    title: 'AI Model Manager（Phase 4 実装予定）',
    desc: '育成したAIモデルの保存・比較・削除・対局採用・JSON入出力を行います。',
    bullets: [
      'モデル名・ID・世代・学習回数・重みパラメータの管理',
      '破損データを書き込む前に検知するJSONインポート検証',
      '育成モデルを Game 画面のCPU席へそのまま搭載',
    ],
  },
});

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWriteJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // プライベートモード等で容量制限時は黙ってスキップ
  }
}

function sanitizeCpuDifficulties(raw) {
  if (!Array.isArray(raw) || raw.length !== 3) return DEFAULT_CPU.slice();
  return raw.map((id, idx) => {
    const info = getDifficultyInfo(id);
    return info?.implemented ? info.id : DEFAULT_CPU[idx];
  });
}

function sanitizeUiPrefs(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_UI_PREFS };
  return {
    handLayout: raw.handLayout === 'row' ? 'row' : 'fan',
    autoSort: raw.autoSort !== false,
    cpuDelayMs: [250, 650, 1100].includes(raw.cpuDelayMs) ? raw.cpuDelayMs : 650,
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function loadDefaultRulesConfig() {
  try {
    const res = await fetch('./data/default-rules.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch {
    return { schemaVersion: 1, defaultPreset: 'standard', rules: DEFAULT_RULES, presets: {} };
  }
}

async function bootstrap() {
  const fileNotice = document.getElementById('fileNotice');
  if (window.location.protocol === 'file:') {
    fileNotice.hidden = false;
  }

  const mobileBrandMark = document.getElementById('mobileBrandMark');
  mobileBrandMark.innerHTML = getIconSvg('brand', 18);

  const mainView = document.getElementById('mainView');
  const snackbar = document.getElementById('snackbar');
  const themeToggleBtn = document.getElementById('themeToggleBtn');

  let snackTimer = null;
  function showToast(message) {
    snackbar.textContent = message;
    snackbar.hidden = false;
    if (snackTimer !== null) clearTimeout(snackTimer);
    snackTimer = setTimeout(() => {
      snackbar.hidden = true;
    }, 2800);
  }

  const rulesConfig = await loadDefaultRulesConfig();
  const savedTheme = safeReadJson(KEYS.theme, 'system');
  const state = {
    rulesConfig,
    rules: normalizeRules(safeReadJson(KEYS.rules, rulesConfig.rules)),
    cpuDifficulties: sanitizeCpuDifficulties(safeReadJson(KEYS.cpu, DEFAULT_CPU)),
    uiPrefs: sanitizeUiPrefs(safeReadJson(KEYS.prefs, DEFAULT_UI_PREFS)),
    theme: ['light', 'dark', 'system'].includes(savedTheme) ? savedTheme : 'system',
  };

  function resolveEffectiveTheme(themePref) {
    if (themePref === 'dark' || themePref === 'light') return themePref;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }

  function applyTheme() {
    const eff = resolveEffectiveTheme(state.theme);
    document.documentElement.setAttribute('data-theme', eff);
    themeToggleBtn.innerHTML = getIconSvg(eff === 'dark' ? 'sun' : 'moon', 20);
  }

  applyTheme();
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (state.theme === 'system') applyTheme();
    });
  }

  themeToggleBtn.addEventListener('click', () => {
    const eff = resolveEffectiveTheme(state.theme);
    state.theme = eff === 'dark' ? 'light' : 'dark';
    safeWriteJson(KEYS.theme, state.theme);
    applyTheme();
    if (router.getCurrentRoute() === 'settings') settingsScreen.render();
  });

  const getConfig = () => state;

  let router;
  const gameScreen = createGameScreen({
    rootEl: mainView,
    getConfig,
    onUpdatePrefs: (patch) => {
      state.uiPrefs = sanitizeUiPrefs({ ...state.uiPrefs, ...patch });
      safeWriteJson(KEYS.prefs, state.uiPrefs);
      gameScreen.onPrefsUpdated();
    },
    onOpenSettings: () => router.navigate('settings'),
    showToast,
    onSessionChanged: () => {
      if (router.getCurrentRoute() === 'dashboard') renderDashboard();
    },
  });

  const settingsScreen = createSettingsScreen({
    rootEl: mainView,
    getConfig,
    onUpdateRules: (nextRules) => {
      state.rules = nextRules;
      safeWriteJson(KEYS.rules, nextRules);
      gameScreen.onPrefsUpdated();
      showToast('ルールを保存しました（新規セッションから反映）');
    },
    onUpdateCpu: (nextCpu) => {
      state.cpuDifficulties = sanitizeCpuDifficulties(nextCpu);
      safeWriteJson(KEYS.cpu, state.cpuDifficulties);
      gameScreen.onPrefsUpdated();
      showToast('CPU設定を保存しました（新規セッションから反映）');
    },
    onUpdatePrefs: (patch) => {
      state.uiPrefs = sanitizeUiPrefs({ ...state.uiPrefs, ...patch });
      safeWriteJson(KEYS.prefs, state.uiPrefs);
      gameScreen.onPrefsUpdated();
    },
    onUpdateTheme: (themeValue) => {
      state.theme = ['light', 'dark', 'system'].includes(themeValue) ? themeValue : 'system';
      safeWriteJson(KEYS.theme, state.theme);
      applyTheme();
    },
    onResetDefaults: () => {
      state.rules = normalizeRules(rulesConfig.rules);
      state.cpuDifficulties = DEFAULT_CPU.slice();
      state.uiPrefs = { ...DEFAULT_UI_PREFS };
      state.theme = 'system';
      safeWriteJson(KEYS.rules, state.rules);
      safeWriteJson(KEYS.cpu, state.cpuDifficulties);
      safeWriteJson(KEYS.prefs, state.uiPrefs);
      safeWriteJson(KEYS.theme, state.theme);
      applyTheme();
      gameScreen.onPrefsUpdated();
      showToast('初期設定に戻しました');
    },
    onStartNewGame: () => {
      router.navigate('game');
      gameScreen.startNewSession();
    },
  });

  function renderDashboard() {
    const summary = gameScreen.getDashboardSummary();
    const roundsPlayed = summary?.roundsPlayed ?? 0;
    const wins = summary?.wins ?? 0;
    const winRate = roundsPlayed > 0 ? `${((wins / roundsPlayed) * 100).toFixed(1)}%` : '-';
    const avgRank = summary?.avgRank != null ? `${summary.avgRank.toFixed(2)}位` : '-';

    const recentHtml =
      summary && summary.recentRounds.length > 0
        ? `
          <table class="data-table">
            <thead><tr><th>ゲーム</th><th>あなたの順位</th><th>確定階級</th><th>手数</th></tr></thead>
            <tbody>
              ${summary.recentRounds
                .map((r) => {
                  const myRank = r.finalRanks[0];
                  const myClass = CLASS_LABELS_JA[r.classes[0]] ?? '';
                  return `<tr><td>第${r.roundNumber}戦</td><td><strong>${myRank}位</strong></td><td>${escapeHtml(myClass)}</td><td class="tabular">${r.turnCount}手</td></tr>`;
                })
                .join('')}
            </tbody>
          </table>
        `
        : '<p class="muted" style="margin:0;">まだこのセッションの対局結果はありません。「対戦を開く」から遊んでみてください。</p>';

    mainView.innerHTML = `
      <div class="page-container">
        <section class="kpi-grid" aria-label="現在セッション成績">
          <div class="kpi-card">
            <div class="kpi-label">完了ゲーム数（現在）</div>
            <div class="kpi-value">${roundsPlayed}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">1位獲得数</div>
            <div class="kpi-value">${wins}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">勝率</div>
            <div class="kpi-value">${winRate}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label">平均順位</div>
            <div class="kpi-value">${avgRank}</div>
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">${getIconSvg('game', 18)}クイックスタート</h2>
          <p class="section-desc">現在は Phase 2（対戦・14特殊ルール・基本CPU・テスト環境）が利用可能です。</p>
          <div style="display:flex; flex-wrap:wrap; gap:10px;">
            <button type="button" class="btn btn-primary" data-dash-nav="game">${getIconSvg('play', 16)}対戦を開く</button>
            <button type="button" class="btn btn-outlined" data-dash-nav="settings">${getIconSvg('settings', 16)}ルール・CPU設定</button>
            <a class="btn btn-tonal" href="./tests/index.html">${getIconSvg('test', 16)}自動テスト画面</a>
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">${getIconSvg('statistics', 18)}現在のセッション履歴</h2>
          ${recentHtml}
          <p class="muted" style="font-size:0.8rem; margin:12px 0 0;">
            ブラウザを閉じても残る長期履歴・グラフ・AIモデル統計は Phase 4〜5 の IndexedDB 実装で追加予定です。
          </p>
        </section>
      </div>
    `;

    mainView.querySelectorAll('[data-dash-nav]').forEach((btn) => {
      btn.addEventListener('click', () => router.navigate(btn.getAttribute('data-dash-nav')));
    });
  }

  function renderPlannedScreen(routeId) {
    const route = ROUTES.find((r) => r.id === routeId);
    const info = PLANNED_DETAILS[routeId];
    const bullets = (info?.bullets ?? []).map((b) => `<li>${escapeHtml(b)}</li>`).join('');
    mainView.innerHTML = `
      <div class="page-container">
        <section class="surface-card planned-card">
          <div class="planned-icon">${getIconSvg(route?.icon ?? 'brand', 28)}</div>
          <span class="chip chip-primary" style="margin-bottom:10px;">${escapeHtml(route?.phase ?? '')} で実装予定</span>
          <h2 style="margin:6px 0 8px; font-size:1.2rem;">${escapeHtml(info?.title ?? route?.label ?? '')}</h2>
          <p class="muted" style="margin:0;">${escapeHtml(info?.desc ?? '')}</p>
          <ul class="planned-list">${bullets}</ul>
          <p class="muted" style="font-size:0.82rem; margin:0 0 18px;">
            見た目だけのダミー機能は配置していません。現在はこの下のボタンから対戦やルール設定を利用できます。
          </p>
          <div style="display:flex; justify-content:center; flex-wrap:wrap; gap:10px;">
            <button type="button" class="btn btn-primary" data-planned-nav="game">対戦画面へ戻る</button>
            <button type="button" class="btn btn-outlined" data-planned-nav="settings">設定を開く</button>
          </div>
        </section>
      </div>
    `;
    mainView.querySelectorAll('[data-planned-nav]').forEach((btn) => {
      btn.addEventListener('click', () => router.navigate(btn.getAttribute('data-planned-nav')));
    });
  }

  router = createRouter({
    sideNavEl: document.getElementById('sideNav'),
    bottomNavEl: document.getElementById('bottomNav'),
    moreDrawerEl: document.getElementById('moreDrawer'),
    drawerBackdropEl: document.getElementById('drawerBackdrop'),
    topBarTitleEl: document.getElementById('topBarTitle'),
    phaseBadgeEl: document.getElementById('phaseBadge'),
    onNavigate: (routeId) => {
      if (routeId !== 'game') gameScreen.onLeave();
      if (routeId === 'game') {
        gameScreen.mount();
      } else if (routeId === 'settings') {
        settingsScreen.mount();
      } else if (routeId === 'dashboard') {
        renderDashboard();
      } else {
        renderPlannedScreen(routeId);
      }
      mainView.focus({ preventScroll: true });
    },
  });

  router.start();
}

bootstrap();
