import { getIconSvg } from './components/icons.js';

export const ROUTES = Object.freeze([
  Object.freeze({ id: 'dashboard', label: 'Dashboard', shortLabel: 'ホーム', icon: 'dashboard', ready: true, phase: 'Phase 2' }),
  Object.freeze({ id: 'game', label: 'Game', shortLabel: '対戦', icon: 'game', ready: true, phase: 'Phase 2' }),
  Object.freeze({ id: 'training', label: 'AI Training', shortLabel: '育成', icon: 'training', ready: false, phase: 'Phase 4' }),
  Object.freeze({ id: 'tournament', label: 'Tournament', shortLabel: '大会', icon: 'tournament', ready: false, phase: 'Phase 4' }),
  Object.freeze({ id: 'analysis', label: 'Match Analysis', shortLabel: '分析', icon: 'analysis', ready: false, phase: 'Phase 5' }),
  Object.freeze({ id: 'statistics', label: 'Statistics', shortLabel: '統計', icon: 'statistics', ready: false, phase: 'Phase 5' }),
  Object.freeze({ id: 'models', label: 'AI Models', shortLabel: 'モデル', icon: 'models', ready: false, phase: 'Phase 4' }),
  Object.freeze({ id: 'settings', label: 'Settings', shortLabel: '設定', icon: 'settings', ready: true, phase: 'Phase 2' }),
]);

const MOBILE_BAR_IDS = ['dashboard', 'game', 'training', 'settings'];

export function createRouter({
  sideNavEl,
  bottomNavEl,
  moreDrawerEl,
  drawerBackdropEl,
  topBarTitleEl,
  phaseBadgeEl,
  onNavigate,
}) {
  let currentId = 'game';
  let drawerOpen = false;
  const desktopMq = typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 680px)')
    : null;

  function syncMenuTriggerAria() {
    const trigger = bottomNavEl.querySelector('[data-action="open-drawer"]');
    if (trigger) {
      trigger.setAttribute('aria-expanded', drawerOpen ? 'true' : 'false');
    }
  }

  function setDrawerOpen(open) {
    const blockedByViewport = Boolean(desktopMq && desktopMq.matches);
    drawerOpen = Boolean(open && !blockedByViewport);
    moreDrawerEl.hidden = !drawerOpen;
    drawerBackdropEl.hidden = !drawerOpen;
    moreDrawerEl.setAttribute('aria-hidden', drawerOpen ? 'false' : 'true');
    drawerBackdropEl.setAttribute('aria-hidden', drawerOpen ? 'false' : 'true');
    syncMenuTriggerAria();
  }

  function buildNavItemHtml(route, isActive) {
    const tag = route.ready ? '' : `<span class="nav-phase-tag">${route.phase}</span>`;
    return `
      <button
        type="button"
        class="nav-item${isActive ? ' active' : ''}"
        data-route="${route.id}"
        aria-current="${isActive ? 'page' : 'false'}"
      >
        ${getIconSvg(route.icon, 20)}
        <span class="nav-item-label">${route.label}</span>
        ${tag}
      </button>
    `;
  }

  function renderNav() {
    const navItemsHtml = ROUTES.map((r) => buildNavItemHtml(r, r.id === currentId)).join('');

    sideNavEl.innerHTML = `
      <div class="brand-header">
        <div class="brand-logo">${getIconSvg('brand', 22)}</div>
        <div class="brand-text">
          <div class="brand-text-title">Daifugo AI Lab</div>
          <div class="brand-text-sub">Client-Side Platform</div>
        </div>
      </div>
      <div class="nav-list">${navItemsHtml}</div>
      <div class="nav-footer">
        <a class="nav-item" href="./tests/index.html">
          ${getIconSvg('test', 20)}
          <span class="nav-item-label">自動テスト画面</span>
        </a>
        <div class="muted rail-hide" style="font-size:0.74rem; padding: 4px 10px;">
          完全ローカル動作（外部送信なし）
        </div>
      </div>
    `;

    const mobileItemsHtml = MOBILE_BAR_IDS.map((id) => {
      const r = ROUTES.find((item) => item.id === id);
      const isActive = r.id === currentId;
      return `
        <button
          type="button"
          class="bottom-nav-item${isActive ? ' active' : ''}"
          data-route="${r.id}"
          aria-current="${isActive ? 'page' : 'false'}"
        >
          <span class="bottom-icon-pill">${getIconSvg(r.icon, 20)}</span>
          <span>${r.shortLabel}</span>
        </button>
      `;
    }).join('');

    const isOtherActive = !MOBILE_BAR_IDS.includes(currentId);
    bottomNavEl.innerHTML = `
      ${mobileItemsHtml}
      <button
        type="button"
        class="bottom-nav-item${isOtherActive ? ' active' : ''}"
        data-action="open-drawer"
        aria-label="その他の画面"
        aria-controls="moreDrawer"
        aria-expanded="${drawerOpen ? 'true' : 'false'}"
      >
        <span class="bottom-icon-pill">${getIconSvg('menu', 20)}</span>
        <span>メニュー</span>
      </button>
    `;

    moreDrawerEl.innerHTML = `
      <div class="drawer-header">
        <strong>メニュー一覧</strong>
        <button type="button" class="icon-btn" data-action="close-drawer" aria-label="閉じる">
          ${getIconSvg('close', 20)}
        </button>
      </div>
      <div class="nav-list">${navItemsHtml}</div>
      <div class="nav-footer">
        <a class="nav-item" href="./tests/index.html">
          ${getIconSvg('test', 20)}
          <span class="nav-item-label">自動テスト画面</span>
        </a>
      </div>
    `;

    const routeObj = ROUTES.find((r) => r.id === currentId) ?? ROUTES[1];
    topBarTitleEl.textContent = routeObj.label;
    phaseBadgeEl.textContent = routeObj.ready ? '利用可能' : `${routeObj.phase} 予定`;
  }

  function handleContainerClick(ev) {
    const routeBtn = ev.target.closest('[data-route]');
    if (routeBtn) {
      const targetId = routeBtn.getAttribute('data-route');
      setDrawerOpen(false);
      navigate(targetId);
      return;
    }
    const actionBtn = ev.target.closest('[data-action]');
    if (!actionBtn) return;
    const action = actionBtn.getAttribute('data-action');
    if (action === 'open-drawer') setDrawerOpen(true);
    if (action === 'close-drawer') setDrawerOpen(false);
  }

  sideNavEl.addEventListener('click', handleContainerClick);
  bottomNavEl.addEventListener('click', handleContainerClick);
  moreDrawerEl.addEventListener('click', handleContainerClick);
  drawerBackdropEl.addEventListener('click', () => setDrawerOpen(false));

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && drawerOpen) {
      setDrawerOpen(false);
    }
  });

  if (desktopMq) {
    const onViewportChange = () => {
      if (desktopMq.matches && drawerOpen) {
        setDrawerOpen(false);
      }
    };
    if (typeof desktopMq.addEventListener === 'function') {
      desktopMq.addEventListener('change', onViewportChange);
    } else if (typeof desktopMq.addListener === 'function') {
      desktopMq.addListener(onViewportChange);
    }
  }

  function navigate(routeId, options = {}) {
    const exists = ROUTES.some((r) => r.id === routeId);
    const nextId = exists ? routeId : 'game';
    const changed = nextId !== currentId;
    currentId = nextId;
    setDrawerOpen(false);
    if (options.updateHash !== false) {
      try {
        window.location.hash = `#/${nextId}`;
      } catch {
        // hash更新不可環境は無視
      }
    }
    renderNav();
    if (changed || options.force) {
      onNavigate(nextId);
    }
  }

  function getInitialRoute() {
    const raw = (window.location.hash || '').replace(/^#\/?/, '').trim();
    if (ROUTES.some((r) => r.id === raw)) return raw;
    return 'game';
  }

  window.addEventListener('hashchange', () => {
    const raw = (window.location.hash || '').replace(/^#\/?/, '').trim();
    if (ROUTES.some((r) => r.id === raw) && raw !== currentId) {
      navigate(raw, { updateHash: false });
    }
  });

  setDrawerOpen(false);

  return {
    start() {
      navigate(getInitialRoute(), { force: true, updateHash: false });
    },
    navigate,
    getCurrentRoute: () => currentId,
    closeDrawer: () => setDrawerOpen(false),
  };
}
