import { AI_DIFFICULTIES } from '../ai/ai-manager.js';
import { DEFAULT_RULES, applyPreset, computeRuleHash, normalizeRules } from '../rules/rule-engine.js';
import { getIconSvg } from './components/icons.js';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getByPath(obj, path) {
  const parts = path.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

function setByPath(obj, path, value) {
  const parts = path.split('.');
  const clone = structuredClone(obj);
  let cur = clone;
  for (let i = 0; i < parts.length - 1; i += 1) {
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
  return clone;
}

function renderSwitchRow({ path, label, hint, checked, disabled = false, sub = false }) {
  return `
    <div class="setting-row${sub ? ' sub-row' : ''}${disabled ? ' disabled' : ''}">
      <div class="setting-info">
        <div class="setting-label">${escapeHtml(label)}</div>
        ${hint ? `<div class="setting-hint">${escapeHtml(hint)}</div>` : ''}
      </div>
      <label class="switch" aria-label="${escapeHtml(label)}">
        <input type="checkbox" data-rule-path="${escapeHtml(path)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        <span class="switch-track"><span class="switch-thumb"></span></span>
      </label>
    </div>
  `;
}

export function createSettingsScreen({
  rootEl,
  getConfig,
  onUpdateRules,
  onUpdateCpu,
  onUpdatePrefs,
  onUpdateTheme,
  onResetDefaults,
  onStartNewGame,
}) {
  let bound = false;

  function render() {
    const cfg = getConfig();
    const { rules, rulesConfig, cpuDifficulties, uiPrefs, theme } = cfg;
    const currentHash = computeRuleHash(rules);

    const presets = rulesConfig?.presets ?? {};
    const presetButtons = Object.entries(presets)
      .map(([key, info]) => {
        const presetHash = computeRuleHash(applyPreset(rulesConfig, key));
        const active = presetHash === currentHash;
        return `
          <button type="button" class="preset-btn${active ? ' active' : ''}" data-preset="${escapeHtml(key)}">
            <span class="preset-btn-title">${escapeHtml(info.label)}</span>
            <span class="preset-btn-desc">${escapeHtml(info.description)}</span>
          </button>
        `;
      })
      .join('');

    const cpuRows = [0, 1, 2]
      .map((idx) => {
        const options = AI_DIFFICULTIES.map((d) => {
          const selected = cpuDifficulties[idx] === d.id ? 'selected' : '';
          const disabled = d.implemented ? '' : 'disabled';
          const text = d.implemented ? d.labelJa : `${d.labelJa}（${d.plannedPhase}予定）`;
          return `<option value="${escapeHtml(d.id)}" ${selected} ${disabled}>${escapeHtml(text)}</option>`;
        }).join('');
        return `
          <div class="setting-row">
            <div class="setting-info">
              <div class="setting-label">CPU ${idx + 1}（${['左席', '上席', '右席'][idx]}）</div>
              <div class="setting-hint">Lv3〜9（Normal〜God Mode）は Phase 3 で順次追加予定</div>
            </div>
            <select class="select-field" data-cpu-idx="${idx}" aria-label="CPU ${idx + 1} の難易度">
              ${options}
            </select>
          </div>
        `;
      })
      .join('');

    rootEl.innerHTML = `
      <div class="page-container">
        <section class="surface-card">
          <h2 class="section-title">${getIconSvg('cards', 18)}ルールプリセット</h2>
          <p class="section-desc">下のボタンで定番ルールをまとめて切り替えられます。細かい変更は下のスイッチで個別に調整してください。ルール変更は「新規セッション」から反映されます。</p>
          <div class="preset-row">${presetButtons || '<p class="muted">プリセット定義を読み込めませんでした（標準ルール使用中）。</p>'}</div>
          <div class="settings-actions">
            <button type="button" class="btn btn-primary" data-action="start-new">
              ${getIconSvg('play', 16)}
              この設定で新しい対戦を始める
            </button>
            <button type="button" class="btn btn-outlined" data-action="reset-all">
              ${getIconSvg('refresh', 16)}
              初期設定に戻す
            </button>
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">${getIconSvg('training', 18)}CPUの強さ設定</h2>
          <p class="section-desc">すべてのCPUは自分の手札と公開情報だけで判断します（カンニングなし）。</p>
          <div class="setting-group">${cpuRows}</div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">${getIconSvg('settings', 18)}特殊ルール（全14項目）</h2>
          <div class="setting-group">
            ${renderSwitchRow({ path: 'revolution', label: '革命', hint: '同じ数字4枚以上でカードの強さを反転', checked: rules.revolution })}
            ${renderSwitchRow({ path: 'staircaseRevolution', label: '階段革命', hint: '4枚以上の階段でも革命を発動', checked: rules.staircaseRevolution, disabled: !rules.revolution || !rules.staircase, sub: true })}
            ${renderSwitchRow({ path: 'eightCut', label: '8切り', hint: '8を含む出し方で場を流して連続手番', checked: rules.eightCut })}
            ${renderSwitchRow({ path: 'elevenBack', label: '11バック', hint: 'Jを出すと場が流れるまで強さ反転（革命中は相殺）', checked: rules.elevenBack })}
            ${renderSwitchRow({ path: 'spade3Return', label: 'スペ3返し', hint: '単体ジョーカーに対して♠3単体で勝ち場流し', checked: rules.spade3Return })}
            ${renderSwitchRow({ path: 'bind', label: '縛り', hint: '同じマークが2連続で続くと同マーク限定', checked: rules.bind })}
            ${renderSwitchRow({ path: 'gekiBind', label: '激縛り', hint: '同マーク＋連番が続くと次の数字も限定', checked: rules.gekiBind })}
            ${renderSwitchRow({ path: 'staircase', label: '階段', hint: '同マーク連番3枚以上で提出可能（K-A-2可・循環不可）', checked: rules.staircase })}
            ${renderSwitchRow({ path: 'fiveSkip', label: '5飛び', hint: '5を出すと次のプレイヤーをスキップ', checked: rules.fiveSkip })}
            ${renderSwitchRow({ path: 'fiveSkipStack', label: '5飛び（枚数分スキップ）', hint: '5を2枚出したら2人飛ばす', checked: rules.fiveSkipStack, disabled: !rules.fiveSkip, sub: true })}
            ${renderSwitchRow({ path: 'sevenPass', label: '7渡し', hint: '7を出したら手札を次の人に渡す', checked: rules.sevenPass })}
            ${renderSwitchRow({ path: 'tenDiscard', label: '10捨て', hint: '10を出したら手札を捨て札へ捨てる', checked: rules.tenDiscard })}
            ${renderSwitchRow({ path: 'nineReverse', label: '9リバース', hint: '9を出すと進行方向を逆転', checked: rules.nineReverse })}
            ${renderSwitchRow({ path: 'nineReverseStack', label: '9リバース（枚数分反転）', hint: '9を2枚出したら元の方向に戻る', checked: rules.nineReverseStack, disabled: !rules.nineReverse, sub: true })}
            ${renderSwitchRow({ path: 'miyakoOchi', label: '都落ち', hint: '前の大富豪以外が1位上がりすると大富豪は最下位確定', checked: rules.miyakoOchi })}
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">反則上がり</h2>
          <div class="setting-group">
            ${renderSwitchRow({ path: 'foulFinish.enabled', label: '反則上がりを有効にする', hint: '特定のカードで上がると最下位確定', checked: rules.foulFinish.enabled })}
            ${renderSwitchRow({ path: 'foulFinish.onJoker', label: 'ジョーカー上がり反則', checked: rules.foulFinish.onJoker, disabled: !rules.foulFinish.enabled, sub: true })}
            ${renderSwitchRow({ path: 'foulFinish.onEight', label: '8切り上がり反則', checked: rules.foulFinish.onEight, disabled: !rules.foulFinish.enabled || !rules.eightCut, sub: true })}
            ${renderSwitchRow({ path: 'foulFinish.onSpade3', label: 'スペ3返し上がり反則', checked: rules.foulFinish.onSpade3, disabled: !rules.foulFinish.enabled || !rules.spade3Return, sub: true })}
            ${renderSwitchRow({ path: 'foulFinish.onStrongest', label: '最強札上がり反則（通常2／革命3）', checked: rules.foulFinish.onStrongest, disabled: !rules.foulFinish.enabled, sub: true })}
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">ジョーカー関連</h2>
          <div class="setting-group">
            <div class="setting-row">
              <div class="setting-info">
                <div class="setting-label">ジョーカー枚数</div>
                <div class="setting-hint">標準は1枚（53枚使用）</div>
              </div>
              <select class="select-field" data-rule-int="joker.count">
                <option value="1" ${rules.joker.count === 1 ? 'selected' : ''}>1枚（標準）</option>
                <option value="0" ${rules.joker.count === 0 ? 'selected' : ''}>0枚（なし）</option>
              </select>
            </div>
            ${renderSwitchRow({ path: 'joker.allowAsSingle', label: 'ジョーカー単体出し可', checked: rules.joker.allowAsSingle, disabled: rules.joker.count === 0, sub: true })}
            ${renderSwitchRow({ path: 'joker.allowInPair', label: 'ペア・複数枚への混入可', checked: rules.joker.allowInPair, disabled: rules.joker.count === 0, sub: true })}
            ${renderSwitchRow({ path: 'joker.allowInStaircase', label: '階段への混入可', checked: rules.joker.allowInStaircase, disabled: rules.joker.count === 0 || !rules.staircase, sub: true })}
            ${renderSwitchRow({ path: 'joker.jokerBeatsAllInRevolution', label: '革命中もジョーカー単体は最強', checked: rules.joker.jokerBeatsAllInRevolution, disabled: rules.joker.count === 0, sub: true })}
            ${renderSwitchRow({ path: 'joker.ignoresBind', label: '縛り中でもジョーカー単体可', checked: rules.joker.ignoresBind, disabled: rules.joker.count === 0, sub: true })}
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">カード交換・連戦設定</h2>
          <div class="setting-group">
            ${renderSwitchRow({ path: 'exchange.enabled', label: '2戦目以降のカード交換', hint: '下位から最強札が自動献上され、上位が不要札を返却', checked: rules.exchange.enabled })}
            <div class="setting-row${rules.exchange.enabled ? '' : ' disabled'}">
              <div class="setting-info"><div class="setting-label">大富豪 ⇄ 大貧民の枚数</div></div>
              <select class="select-field" data-rule-int="exchange.daifugoToDaihinmin" ${rules.exchange.enabled ? '' : 'disabled'}>
                <option value="0" ${rules.exchange.daifugoToDaihinmin === 0 ? 'selected' : ''}>0枚</option>
                <option value="1" ${rules.exchange.daifugoToDaihinmin === 1 ? 'selected' : ''}>1枚</option>
                <option value="2" ${rules.exchange.daifugoToDaihinmin === 2 ? 'selected' : ''}>2枚（標準）</option>
                <option value="3" ${rules.exchange.daifugoToDaihinmin === 3 ? 'selected' : ''}>3枚</option>
              </select>
            </div>
            <div class="setting-row${rules.exchange.enabled ? '' : ' disabled'}">
              <div class="setting-info"><div class="setting-label">富豪 ⇄ 貧民の枚数</div></div>
              <select class="select-field" data-rule-int="exchange.fugoToHinmin" ${rules.exchange.enabled ? '' : 'disabled'}>
                <option value="0" ${rules.exchange.fugoToHinmin === 0 ? 'selected' : ''}>0枚</option>
                <option value="1" ${rules.exchange.fugoToHinmin === 1 ? 'selected' : ''}>1枚（標準）</option>
                <option value="2" ${rules.exchange.fugoToHinmin === 2 ? 'selected' : ''}>2枚</option>
              </select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-label">1セッションのゲーム数</div></div>
              <select class="select-field" data-rule-int="session.roundsPerSession">
                <option value="1" ${rules.session.roundsPerSession === 1 ? 'selected' : ''}>1戦（単発）</option>
                <option value="3" ${rules.session.roundsPerSession === 3 ? 'selected' : ''}>3戦</option>
                <option value="5" ${rules.session.roundsPerSession === 5 ? 'selected' : ''}>5戦（標準）</option>
                <option value="10" ${rules.session.roundsPerSession === 10 ? 'selected' : ''}>10戦</option>
                <option value="0" ${rules.session.roundsPerSession === 0 ? 'selected' : ''}>無制限（連戦）</option>
              </select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-label">1戦目の先手</div></div>
              <select class="select-field" data-rule-str="session.firstRoundStarter">
                <option value="DIAMOND_3" ${rules.session.firstRoundStarter === 'DIAMOND_3' ? 'selected' : ''}>♦3を持つ人</option>
                <option value="SEAT_0" ${rules.session.firstRoundStarter === 'SEAT_0' ? 'selected' : ''}>常にあなたから</option>
              </select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-label">2戦目以降の先手</div></div>
              <select class="select-field" data-rule-str="session.subsequentRoundStarter">
                <option value="DAIHINMIN" ${rules.session.subsequentRoundStarter === 'DAIHINMIN' ? 'selected' : ''}>大貧民から</option>
                <option value="DIAMOND_3" ${rules.session.subsequentRoundStarter === 'DIAMOND_3' ? 'selected' : ''}>♦3を持つ人</option>
              </select>
            </div>
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">表示・操作設定（即時反映）</h2>
          <div class="setting-group">
            <div class="setting-row">
              <div class="setting-info"><div class="setting-label">テーマ</div></div>
              <select class="select-field" data-pref="theme">
                <option value="system" ${theme === 'system' ? 'selected' : ''}>端末に合わせる</option>
                <option value="light" ${theme === 'light' ? 'selected' : ''}>ライトモード</option>
                <option value="dark" ${theme === 'dark' ? 'selected' : ''}>ダークモード</option>
              </select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-label">手札の並べ方</div></div>
              <select class="select-field" data-pref="handLayout">
                <option value="fan" ${uiPrefs.handLayout === 'fan' ? 'selected' : ''}>重ねて表示（省スペース）</option>
                <option value="row" ${uiPrefs.handLayout === 'row' ? 'selected' : ''}>折り返して全表示</option>
              </select>
            </div>
            <div class="setting-row">
              <div class="setting-info"><div class="setting-label">CPUの思考スピード</div></div>
              <select class="select-field" data-pref="cpuDelayMs">
                <option value="250" ${uiPrefs.cpuDelayMs === 250 ? 'selected' : ''}>速い（0.25秒）</option>
                <option value="650" ${uiPrefs.cpuDelayMs === 650 ? 'selected' : ''}>普通（0.65秒）</option>
                <option value="1100" ${uiPrefs.cpuDelayMs === 1100 ? 'selected' : ''}>ゆっくり（1.1秒）</option>
              </select>
            </div>
            <div class="setting-row">
              <div class="setting-info">
                <div class="setting-label">革命・11バック時に手札を自動整列</div>
                <div class="setting-hint">OFFにすると数字の並び位置を固定します</div>
              </div>
              <label class="switch" aria-label="自動整列">
                <input type="checkbox" data-pref-bool="autoSort" ${uiPrefs.autoSort ? 'checked' : ''} />
                <span class="switch-track"><span class="switch-thumb"></span></span>
              </label>
            </div>
          </div>
        </section>

        <section class="surface-card">
          <h2 class="section-title">保存データについて</h2>
          <p class="section-desc">現在の設定はブラウザ内（localStorage）に自動保存されます。対戦履歴・AIモデル・学習ログを保存する IndexedDB と JSONバックアップ／復元は Phase 4 で実装予定です。</p>
        </section>
      </div>
    `;
  }

  function bindEvents() {
    if (bound) return;
    bound = true;

    rootEl.addEventListener('change', (ev) => {
      const t = ev.target;
      const cfg = getConfig();

      if (t.matches('[data-rule-path]')) {
        const path = t.getAttribute('data-rule-path');
        if (getByPath(cfg.rules, path) === undefined) return;
        const nextRules = normalizeRules(setByPath(cfg.rules, path, t.checked));
        onUpdateRules(nextRules);
        render();
        return;
      }

      if (t.matches('[data-rule-int]')) {
        const path = t.getAttribute('data-rule-int');
        const nextRules = normalizeRules(setByPath(cfg.rules, path, Number.parseInt(t.value, 10)));
        onUpdateRules(nextRules);
        render();
        return;
      }

      if (t.matches('[data-rule-str]')) {
        const path = t.getAttribute('data-rule-str');
        const nextRules = normalizeRules(setByPath(cfg.rules, path, t.value));
        onUpdateRules(nextRules);
        render();
        return;
      }

      if (t.matches('[data-cpu-idx]')) {
        const idx = Number.parseInt(t.getAttribute('data-cpu-idx'), 10);
        const nextCpu = cfg.cpuDifficulties.slice();
        nextCpu[idx] = t.value;
        onUpdateCpu(nextCpu);
        return;
      }

      if (t.matches('[data-pref="theme"]')) {
        onUpdateTheme(t.value);
        return;
      }

      if (t.matches('[data-pref="handLayout"]')) {
        onUpdatePrefs({ handLayout: t.value });
        return;
      }

      if (t.matches('[data-pref="cpuDelayMs"]')) {
        onUpdatePrefs({ cpuDelayMs: Number.parseInt(t.value, 10) });
        return;
      }

      if (t.matches('[data-pref-bool="autoSort"]')) {
        onUpdatePrefs({ autoSort: t.checked });
      }
    });

    rootEl.addEventListener('click', (ev) => {
      const presetBtn = ev.target.closest('[data-preset]');
      if (presetBtn) {
        const key = presetBtn.getAttribute('data-preset');
        const cfg = getConfig();
        const nextRules = applyPreset(cfg.rulesConfig ?? { rules: DEFAULT_RULES }, key);
        onUpdateRules(nextRules);
        render();
        return;
      }

      const actionBtn = ev.target.closest('[data-action]');
      if (!actionBtn) return;
      const action = actionBtn.getAttribute('data-action');
      if (action === 'reset-all') {
        onResetDefaults();
        render();
      } else if (action === 'start-new') {
        onStartNewGame();
      }
    });
  }

  return {
    mount() {
      bindEvents();
      render();
    },
    render,
  };
}
