/**
 * NivasOS Auth, Role Picker & Browse-Flats Landing Screen
 * ---------------------------------------------------------------------------
 * Clean, symbol-first sign-in page with 4 clear roles (Owner, Resident,
 * Watchman, Operator) + live Public Flat Search & Google Maps browser.
 */
import { esc, ICONS } from '../icons.js';
import {
  DEMO_PERSONAS,
  api,
  loadDashboard,
  loadPublicFlats,
  logout,
  saveSession,
  state,
  toast,
  toggleTheme,
  triggerRender
} from './state.js';
import { openPublicReceiptVerifier } from './modals.js';
import { bindDiscoveryEvents, renderDiscoveryPanel } from './discovery.js';

async function loginWithSecret(phone, secret, role) {
  try {
    const res = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ phone, secret, role })
    });
    saveSession({
      token: res.token,
      user: res.user,
      activeWorkspace: res.active_workspace,
      workspaces: res.workspaces,
      requiresMpin: res.requires_mpin
    });
    state.authSecret = '';
    toast(`Signed in as ${res.user.display_name}`, 'success');
    triggerRender();
    if (!res.requires_mpin) await loadDashboard();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function signupOwner(phone, displayName, businessName, secret) {
  try {
    const res = await api('/api/auth/signup-owner', {
      method: 'POST',
      body: JSON.stringify({ phone, display_name: displayName, business_name: businessName, password: secret })
    });
    saveSession({
      token: res.token,
      user: res.user,
      activeWorkspace: res.active_workspace,
      workspaces: res.workspaces,
      requiresMpin: false
    });
    toast(`Welcome ${res.user.display_name}!`, 'success');
    triggerRender();
    await loadDashboard();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderAuthHero() {
  return `
    <div class="auth-hero">
      <div>
        <div class="brand-mark">
          <div class="brand-icon">${ICONS.building}</div>
          <span>NivasOS</span>
          <span class="badge badge-emerald">Property OS</span>
        </div>
        <h1>Find Your Flat. Manage Every Stay.</h1>
        <div style="display:grid;gap:12px;margin-top:24px;max-width:460px">
          <div class="timeline-item" style="display:flex;align-items:center;gap:12px;background:var(--bg-card)">
            <span class="badge badge-sky">${ICONS.search}</span>
            <div><strong>Search Flats + Google Map</strong><div style="font-size:12px;color:var(--text-muted)">Photos, amenities &amp; hospital/school/mall distances</div></div>
          </div>
          <div class="timeline-item" style="display:flex;align-items:center;gap:12px;background:var(--bg-card)">
            <span class="badge badge-emerald">${ICONS.shield}</span>
            <div><strong>Operator Assisted &amp; Private</strong><div style="font-size:12px;color:var(--text-muted)">Operator links verified Residents • Private Owner finances stay hidden</div></div>
          </div>
          <div class="timeline-item" style="display:flex;align-items:center;gap:12px;background:var(--bg-card)">
            <span class="badge badge-amber">${ICONS.sparkles}</span>
            <div><strong>AI Meter Scan + PDF Receipts</strong><div style="font-size:12px;color:var(--text-muted)">Extract electric units from photo &amp; download verified receipts</div></div>
          </div>
        </div>
        <div style="margin-top:22px">
          <button type="button" class="btn btn-primary" id="hero-browse-flats">${ICONS.mapPin} Browse Available Flats &amp; Map</button>
        </div>
      </div>
      <div style="font-size:12px;color:var(--text-soft)">SQLite Multi-Tenant DB • Owner Privacy • Zero SMS OTP Cost</div>
    </div>
  `;
}

export function renderAuth() {
  const app = document.getElementById('app');

  if (state.requiresMpin) {
    app.innerHTML = `
      <div class="auth-shell">
        ${renderAuthHero()}
        <div class="auth-panel">
          <div class="auth-card">
            <span class="badge badge-amber">${ICONS.lock} Owner Security</span>
            <h2 style="margin:12px 0 6px">Verify 6-Digit MPIN</h2>
            <form id="mpin-form" style="display:grid;gap:12px;margin-top:16px">
              <input id="mpin-input" type="password" maxlength="6" placeholder="••••••" required />
              <button class="btn btn-primary" type="submit">Unlock Owner Dashboard</button>
              <button class="btn btn-secondary" type="button" id="mpin-cancel">Sign Out</button>
            </form>
          </div>
        </div>
      </div>
    `;
    document.getElementById('mpin-form').onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/verify-mpin', {
          method: 'POST',
          body: JSON.stringify({ mpin: document.getElementById('mpin-input').value.trim() })
        });
        saveSession({ token: res.token, user: state.user, activeWorkspace: state.activeWorkspace, workspaces: state.workspaces, requiresMpin: false });
        triggerRender();
        await loadDashboard();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    document.getElementById('mpin-cancel').onclick = logout;
    return;
  }

  // Dedicated Flat Search & Google Map Screen (before login)
  if (state.authView === 'discover') {
    app.innerHTML = `
      <header class="topbar">
        <div class="topbar-left">
          <div class="brand-mark"><div class="brand-icon">${ICONS.building}</div><span>NivasOS</span></div>
          <span class="badge badge-emerald">${ICONS.mapPin} Flat Finder</span>
        </div>
        <div class="topbar-right">
          <button class="btn btn-secondary btn-sm" id="theme-toggle-auth">${ICONS.sun} ${state.theme === 'dark' ? 'Light' : 'Dark'}</button>
          <button class="btn btn-primary btn-sm" id="disc-top-signin">${ICONS.key} Sign In</button>
        </div>
      </header>
      <main class="main-container">${renderDiscoveryPanel({ embedded: false })}</main>
    `;
    document.getElementById('theme-toggle-auth').onclick = toggleTheme;
    document.getElementById('disc-top-signin').onclick = () => {
      state.authView = 'login';
      triggerRender();
    };
    bindDiscoveryEvents();
    if (!state.publicListings) {
      loadPublicFlats().then(triggerRender).catch((err) => toast(err.message, 'error'));
    }
    return;
  }

  const secretHelper = {
    operator: 'Operator PIN (Demo: 123456)',
    owner: 'Owner Password or 6-digit PIN',
    resident: 'Resident Password or 4-digit Join Code from Operator',
    watchman: 'Watchman 4-digit PIN (Demo: 1122)'
  }[state.authRole] || 'Password / PIN';

  app.innerHTML = `
    <div class="auth-shell">
      ${renderAuthHero()}
      <div class="auth-panel">
        <div class="auth-card">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
            <span class="badge badge-sky">${ICONS.shield} Secure PIN Login</span>
            <div style="display:flex;gap:6px">
              <button class="btn btn-secondary btn-sm" id="btn-auth-discover">${ICONS.mapPin} Browse Flats</button>
              <button class="btn btn-secondary btn-sm" id="theme-toggle-auth">${ICONS.sun}</button>
            </div>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:16px">
            <button type="button" class="btn btn-sm ${state.authView === 'login' ? 'btn-primary' : 'btn-secondary'}" data-auth-view="login">${ICONS.key} Sign In</button>
            <button type="button" class="btn btn-sm ${state.authView === 'signup' ? 'btn-primary' : 'btn-secondary'}" data-auth-view="signup">${ICONS.plus} Owner Signup</button>
          </div>

          ${state.authView === 'login' ? `
            <form id="login-form" style="display:grid;gap:12px">
              <div class="field">
                <label>Role</label>
                <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px">
                  ${[
                    ['owner', '🏢 Owner'],
                    ['resident', '🏠 Resident'],
                    ['watchman', '🛡️ Guard'],
                    ['operator', '🧭 Operator']
                  ].map(([val, lbl]) => `
                    <button type="button" class="btn btn-sm ${state.authRole === val ? 'btn-primary' : 'btn-secondary'}" data-auth-role="${val}" style="padding:7px 6px;font-size:12px">${lbl}</button>
                  `).join('')}
                </div>
              </div>
              <div class="field">
                <label>${ICONS.phone} Mobile Number</label>
                <input id="phone-input" type="tel" maxlength="10" value="${esc(state.authPhone)}" placeholder="10-digit mobile" required />
              </div>
              <div class="field">
                <label>${ICONS.lock} Password / PIN / Join Code</label>
                <input id="secret-input" type="password" minlength="4" value="${esc(state.authSecret)}" placeholder="Enter PIN or Join Code" required />
                <div style="font-size:11.5px;color:var(--text-muted);margin-top:4px">${secretHelper}</div>
              </div>
              <button class="btn btn-primary" type="submit">Sign In as ${esc(state.authRole.toUpperCase())}</button>
            </form>
          ` : `
            <form id="owner-signup-form" style="display:grid;gap:10px">
              <div class="field"><label>Full Name</label><input id="signup-name" placeholder="Owner Name" required /></div>
              <div class="field"><label>Property Name</label><input id="signup-biz" placeholder="Apartment / Building Name" required /></div>
              <div class="field"><label>Mobile Number</label><input id="signup-phone" type="tel" maxlength="10" placeholder="10-digit mobile" required /></div>
              <div class="field"><label>Create Password / 6-Digit PIN</label><input id="signup-secret" type="password" minlength="4" placeholder="At least 4 chars" required /></div>
              <button class="btn btn-primary" type="submit">Create Owner Account</button>
            </form>
          `}

          <div style="margin-top:12px;display:flex;justify-content:flex-end">
            <button class="btn btn-secondary btn-sm" type="button" id="btn-public-verify-rcpt">${ICONS.receipt} Verify Receipt</button>
          </div>

          <details class="demo-drawer">
            <summary>Quick Test Accounts (Operator, Owner, Resident, Watchman)</summary>
            <div class="persona-grid">
              ${DEMO_PERSONAS.map((p, idx) => `
                <button class="persona-btn" data-persona="${idx}">
                  <div>
                    <div style="font-size:13px;font-weight:600">${esc(p.label)}</div>
                    <div style="font-size:11px;color:var(--text-muted)">${esc(p.sub)}</div>
                  </div>
                  <span class="badge badge-neutral">${esc(p.badge)}</span>
                </button>
              `).join('')}
            </div>
          </details>
        </div>
      </div>
    </div>
  `;

  document.getElementById('theme-toggle-auth').onclick = toggleTheme;
  document.getElementById('btn-public-verify-rcpt').onclick = openPublicReceiptVerifier;
  const openDiscovery = async () => {
    state.authView = 'discover';
    triggerRender();
    await loadPublicFlats();
    triggerRender();
  };
  document.getElementById('hero-browse-flats').onclick = openDiscovery;
  document.getElementById('btn-auth-discover').onclick = openDiscovery;

  document.querySelectorAll('[data-auth-view]').forEach((btn) => {
    btn.onclick = () => {
      state.authView = btn.dataset.authView;
      triggerRender();
    };
  });

  document.querySelectorAll('[data-auth-role]').forEach((btn) => {
    btn.onclick = () => {
      state.authRole = btn.dataset.authRole;
      triggerRender();
    };
  });

  document.querySelectorAll('[data-persona]').forEach((btn) => {
    btn.onclick = async () => {
      const p = DEMO_PERSONAS[Number(btn.dataset.persona)];
      await loginWithSecret(p.phone, p.secret, p.role);
    };
  });

  const loginForm = document.getElementById('login-form');
  if (loginForm) {
    loginForm.onsubmit = async (e) => {
      e.preventDefault();
      state.authPhone = document.getElementById('phone-input').value.trim();
      await loginWithSecret(state.authPhone, document.getElementById('secret-input').value, state.authRole);
    };
  }

  const signupForm = document.getElementById('owner-signup-form');
  if (signupForm) {
    signupForm.onsubmit = async (e) => {
      e.preventDefault();
      await signupOwner(
        document.getElementById('signup-phone').value.trim(),
        document.getElementById('signup-name').value.trim(),
        document.getElementById('signup-biz').value.trim(),
        document.getElementById('signup-secret').value
      );
    };
  }
}
