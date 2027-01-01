/**
 * NivasOS Main Frontend Entry Point & Role Router
 * ---------------------------------------------------------------------------
 * Clean, lightweight SPA router connecting:
 *   - Top navigation bar (role badge, workspace switcher, PIN modal, sign out)
 *   - Auth & Flat Discovery (`auth.js` / `discovery.js`)
 *   - Operator Console (`operator.js`)
 *   - Owner Dashboard (`owner.js`)
 *   - Resident App (`resident.js`)
 *   - Watchman Console (`watchman.js`)
 */
import { esc, ICONS } from '../icons.js';
import {
  api,
  loadDashboard,
  logout,
  saveSession,
  setRenderCallback,
  state,
  toast,
  toggleTheme
} from './state.js';
import { openCommandPalette, openSetPinModal } from './modals.js';
import { renderAuth } from './auth.js';
import { renderOperatorApp } from './operator.js';
import { renderOwnerApp } from './owner.js';
import { renderResidentApp } from './resident.js';
import { renderWatchmanApp } from './watchman.js';

export function renderTopbar() {
  const ws = state.activeWorkspace;
  const roleLabel = ws?.role === 'operator'
    ? '🧭 Operator'
    : ws?.role === 'owner'
      ? '🏢 Owner'
      : ws?.role === 'resident'
        ? `🏠 Resident${ws?.room_number ? ` #${esc(ws.room_number)}` : ''}`
        : '🛡️ Watchman';

  return `
    <header class="topbar">
      <div class="topbar-left">
        <div class="brand-mark"><div class="brand-icon">${ICONS.building}</div><span>NivasOS</span></div>
        <span class="badge ${ws?.role === 'owner' ? 'badge-sky' : 'badge-emerald'}">${roleLabel}</span>
        ${state.workspaces.length > 1 ? `
          <select id="workspace-switcher" style="width:auto;padding:6px 10px;font-size:12.5px">
            ${state.workspaces.map((w) => `
              <option value="${esc(w.assignment_id)}" ${w.assignment_id === ws.assignment_id ? 'selected' : ''}>
                ${esc(w.business_name)} (${esc(w.role)}${w.room_number ? ` #${w.room_number}` : ''})
              </option>
            `).join('')}
          </select>
        ` : ''}
      </div>
      <div class="topbar-right">
        ${ws?.role === 'owner' ? `
          <button class="search-trigger" id="open-cmd-k">
            <span style="display:inline-flex;align-items:center;gap:6px">${ICONS.search} Flat / Tenant…</span>
            <kbd>Ctrl+K</kbd>
          </button>
        ` : ''}
        <button class="btn btn-secondary btn-sm" id="theme-toggle">${ICONS.sun} ${state.theme === 'dark' ? 'Light' : 'Dark'}</button>
        <button class="btn btn-secondary btn-sm" id="change-pin-btn">${ICONS.lock} PIN</button>
        <div style="font-size:12.5px;color:var(--text-muted)">${esc(state.user?.display_name)}</div>
        <button class="btn btn-secondary btn-sm" id="logout-btn">Sign out</button>
      </div>
    </header>
  `;
}

export function bindTopbarEvents() {
  document.getElementById('theme-toggle').onclick = toggleTheme;
  document.getElementById('change-pin-btn').onclick = openSetPinModal;
  document.getElementById('logout-btn').onclick = logout;
  const cmdBtn = document.getElementById('open-cmd-k');
  if (cmdBtn) cmdBtn.onclick = openCommandPalette;
  const sw = document.getElementById('workspace-switcher');
  if (sw) {
    sw.onchange = async () => {
      try {
        const res = await api('/api/auth/switch-workspace', { method: 'POST', body: JSON.stringify({ assignment_id: sw.value }) });
        saveSession({ token: res.token, user: state.user, activeWorkspace: res.active_workspace, workspaces: state.workspaces, requiresMpin: false });
        state.selectedRoomId = null;
        state.dashboard = null;
        toast(`Switched to ${res.active_workspace.business_name}`, 'success');
        await loadDashboard();
      } catch (err) { toast(err.message, 'error'); }
    };
  }
}

export function render() {
  if (!state.token || state.requiresMpin) {
    renderAuth();
    return;
  }
  const role = state.activeWorkspace?.role;
  if (role === 'operator') return renderOperatorApp(renderTopbar, bindTopbarEvents);
  if (role === 'owner') return renderOwnerApp(renderTopbar, bindTopbarEvents);
  if (role === 'resident') return renderResidentApp(renderTopbar, bindTopbarEvents);
  return renderWatchmanApp(renderTopbar, bindTopbarEvents);
}

setRenderCallback(render);

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openCommandPalette();
  }
});

render();
if (state.token && !state.requiresMpin) {
  loadDashboard();
}
