/**
 * NivasOS Property Owner Command Center
 * ---------------------------------------------------------------------------
 * Clean, symbol-driven Owner dashboard:
 *   - Compact KPIs + Flat Grid + Quick Filters
 *   - Monthly Tanker Split & Extra Charges + 1-click WhatsApp Share
 *   - Given Facilities Verification Tracker
 *   - Watchman Gate Security Logs & Staff Management
 *   - Tickets, Dual PDF Receipt Ledger & SQLite DB Isolation Panel
 */
import { esc, ICONS, inr, shortDateTime } from '../icons.js';
import {
  api,
  buildReceiptWhatsappMsg,
  buildTankerSplitWhatsappMsg,
  buildTankerWhatsappMsg,
  state,
  toast,
  triggerRender,
  whatsappUrl
} from './state.js';
import { downloadReceiptPdf, openReceiptModal } from './modals.js';
import { openAddFlatModal, openEditBuildingModal, openNewBuildingModal, openOnboardModal } from './owner-modals.js';
import { bindDrawerEvents, renderRoomDrawer } from './owner-drawer.js';

function renderOwnerOverviewTab(d, roomsFiltered) {
  return `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <button class="btn btn-sm ${state.selectedBuildingId === 'all' ? 'btn-primary' : 'btn-secondary'}" data-bld="all">All (${d.rooms.length})</button>
        ${d.buildings.map((b) => `
          <button class="btn btn-sm ${state.selectedBuildingId === b.id ? 'btn-primary' : 'btn-secondary'}" data-bld="${esc(b.id)}">
            ${ICONS.building} ${esc(b.name)}
          </button>
        `).join('')}
        ${d.buildings.length ? `<button class="btn btn-secondary btn-sm" id="btn-edit-building">✏️ Edit Building</button>` : ''}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <input id="owner-room-search" value="${esc(state.roomSearch)}" placeholder="🔍 Flat # or Resident…" style="width:175px;padding:7px 10px" />
        <select id="owner-status-filter" style="width:130px;padding:7px 10px">
          <option value="all" ${state.roomStatusFilter === 'all' ? 'selected' : ''}>All Flats</option>
          <option value="occupied" ${state.roomStatusFilter === 'occupied' ? 'selected' : ''}>Occupied</option>
          <option value="due" ${state.roomStatusFilter === 'due' ? 'selected' : ''}>Due</option>
          <option value="paid" ${state.roomStatusFilter === 'paid' ? 'selected' : ''}>Paid</option>
          <option value="vacant" ${state.roomStatusFilter === 'vacant' ? 'selected' : ''}>Vacant</option>
        </select>
        <button class="btn btn-secondary btn-sm" id="btn-run-rent-cycle">${ICONS.zap} Run Cycle</button>
      </div>
    </div>

    ${roomsFiltered.length === 0 ? `
      <div class="empty-state">
        <div style="font-size:26px;margin-bottom:6px">🏢</div>
        No flats match your filter. Add a building or ask your <strong>Operator</strong> to set up properties.
      </div>
    ` : `
      <div class="room-grid">
        ${roomsFiltered.map((r) => {
          const bill = r.current_bill;
          const bName = d.buildings.find((b) => b.id === r.building_id)?.name || '';
          let statusClass = 'status-vacant';
          let badge = '<span class="badge badge-neutral">Vacant</span>';
          if (r.tenancy) {
            if (r.tenancy.status === 'notice') {
              statusClass = 'status-notice';
              badge = '<span class="badge badge-rose">Notice</span>';
            } else if (bill?.status === 'paid') {
              statusClass = 'status-paid';
              badge = '<span class="badge badge-emerald">Paid</span>';
            } else if (bill?.electricity_mode === 'not_included' && bill.units_consumed === 0) {
              statusClass = 'status-pending_meter';
              badge = '<span class="badge badge-sky">⚡ Scan Meter</span>';
            } else {
              statusClass = 'status-billed';
              badge = `<span class="badge badge-amber">Due ${inr(bill?.balance_due || 0)}</span>`;
            }
          }
          return `
            <button class="room-card ${statusClass}" data-open-room="${esc(r.id)}">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <strong style="font-size:17px">🏠 ${esc(r.room_number)}</strong>
                ${badge}
              </div>
              <div style="font-size:11.5px;color:var(--text-muted);margin-top:3px">${esc(bName)} • ${esc(r.unit_type)} • Fl ${r.floor_number}</div>
              <div style="margin-top:12px;font-weight:600;font-size:13.5px">${r.tenancy ? esc(r.tenancy.head_name) : '<span style="color:var(--text-soft)">Available</span>'}</div>
              ${r.tenancy && bill ? `
                <div style="display:flex;justify-content:space-between;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);font-size:12px">
                  <span style="color:var(--text-muted)">Cycle</span>
                  <strong class="tabular">${inr(bill.total_due)}</strong>
                </div>
              ` : ''}
            </button>
          `;
        }).join('')}
      </div>
    `}
  `;
}

function renderOwnerExtraTab(d) {
  const extraCharges = d.extra_charges || [];
  return `
    <div style="display:grid;gap:16px">
      <div class="split-2">
        <div class="card">
          <div class="section-header"><h3 class="section-title">${ICONS.droplet} Monthly Tanker Split</h3><span class="badge badge-sky">Auto Equal</span></div>
          <form id="tanker-bill-form" style="display:grid;gap:10px">
            <div class="form-grid">
              <div class="field"><label>Building</label><select id="tb-building">${d.buildings.map((b) => `<option value="${esc(b.id)}" data-flats="${d.rooms.filter((r) => r.building_id === b.id).length}">${esc(b.name)}</option>`).join('') || '<option value="">No building</option>'}</select></div>
              <div class="field"><label>Month</label><input id="tb-month" type="month" value="${esc(d.current_month)}" required /></div>
              <div class="field"><label>Total Tanker Bill (₹)</label><input id="tb-amount" type="number" min="1" value="3000" required /></div>
              <div class="field"><label>Note</label><input id="tb-title" value="Water Tanker Bill" required /></div>
            </div>
            <div id="tb-split-preview" class="badge badge-emerald" style="padding:7px 10px">Preview</div>
            <button class="btn btn-primary" type="submit">Add Tanker Bill</button>
          </form>
        </div>

        <div class="card">
          <div class="section-header"><h3 class="section-title">${ICONS.plus} Extra Charge</h3></div>
          <form id="extra-charge-form" style="display:grid;gap:10px">
            <div class="form-grid">
              <div class="field"><label>Building</label><select id="xc-building">${d.buildings.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('') || '<option value="">No building</option>'}</select></div>
              <div class="field"><label>Month</label><input id="xc-month" type="month" value="${esc(d.current_month)}" required /></div>
              <div class="field"><label>Title</label><input id="xc-title" placeholder="e.g. Lift Repair" required /></div>
              <div class="field"><label>Amount (₹)</label><input id="xc-amount" type="number" min="1" value="600" required /></div>
              <div class="field">
                <label>Split</label>
                <select id="xc-split"><option value="all_flats">All Flats</option><option value="single_flat">Single Flat</option></select>
              </div>
              <div class="field" id="xc-room-wrap" style="display:none"><label>Flat</label><select id="xc-room">${d.rooms.map((r) => `<option value="${esc(r.id)}">#${esc(r.room_number)}</option>`).join('')}</select></div>
            </div>
            <button class="btn btn-secondary" type="submit">Save Extra Charge</button>
          </form>
        </div>
      </div>

      <div class="card">
        <div class="section-header"><h3 class="section-title">Recorded Tanker &amp; Extra Bills</h3><span class="badge badge-neutral">${extraCharges.length}</span></div>
        <div class="timeline">
          ${extraCharges.map((c) => `
            <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
              <div>
                <span class="badge ${c.charge_type === 'tanker_bill' ? 'badge-sky' : 'badge-amber'}">${c.charge_type === 'tanker_bill' ? '💧 TANKER' : '➕ EXTRA'}</span>
                <strong style="margin-left:6px">${esc(c.title)}</strong> • ${inr(c.total_amount)} (${inr(c.per_flat_share)}/flat)
              </div>
              <div style="display:flex;gap:6px">
                <a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl('', buildTankerWhatsappMsg({ charge: c, businessName: d.owner?.business_name })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} Share</a>
                <button class="btn btn-rose btn-sm" data-del-extra="${esc(c.id)}">Remove</button>
              </div>
            </div>
          `).join('') || '<div style="font-size:13px;color:var(--text-muted)">None recorded yet.</div>'}
        </div>
      </div>
    </div>
  `;
}

function renderOwnerFacilitiesTab(d) {
  const occupied = d.rooms.filter((r) => r.tenancy);
  return `
    <div class="card">
      <div class="section-header"><h3 class="section-title">${ICONS.check} Given Facilities Checklists</h3></div>
      <div class="room-grid">
        ${occupied.map((room) => {
          const ho = room.handover_checklists?.[0];
          const fac = ho?.facilities || room.tenancy?.owner_facilities;
          return `
            <div class="room-card ${ho ? 'status-paid' : 'status-billed'}">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <strong>🏠 Flat ${esc(room.room_number)}</strong>
                <span class="badge ${ho ? 'badge-emerald' : 'badge-amber'}">${ho ? 'Verified' : 'Pending'}</span>
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin:4px 0 8px">${esc(room.tenancy.head_name)}</div>
              ${fac ? `
                <div class="amenity-chips">
                  <span class="chip">🎨 ${fac.color_given_by_owner ? 'Yes' : 'No'}</span>
                  <span class="chip">🌀 ${fac.fans_count ?? ho?.fans_count ?? 0}</span>
                  <span class="chip">💡 ${fac.lights_count ?? ho?.bulbs_count ?? 0}</span>
                  <span class="chip">💧 ${fac.ro_filter ? 'RO' : 'No RO'}</span>
                  <span class="chip">🔥 ${fac.geyser ? 'Geyser' : 'No'}</span>
                  <span class="chip">🔌 ${fac.all_switches_working ? 'OK' : 'Fix'}</span>
                </div>
              ` : '<span style="font-size:12px;color:var(--text-soft)">Pending inspection</span>'}
            </div>
          `;
        }).join('') || '<p style="color:var(--text-muted)">No occupied flats.</p>'}
      </div>
    </div>
  `;
}

function renderOwnerWatchmanTab(d) {
  return `
    <div class="split-2">
      <div class="card">
        <div class="section-header"><h3 class="section-title">${ICONS.shield} Building Security &amp; Tank Logs</h3><span class="badge badge-emerald">${d.watchman_logs.length}</span></div>
        <div class="timeline" style="max-height:420px;overflow-y:auto">
          ${d.watchman_logs.map((l) => `
            <div class="timeline-item">
              <div style="display:flex;justify-content:space-between;font-size:12px">
                <span class="badge badge-sky">${esc(l.log_type)}</span>
                <span style="color:var(--text-muted)">${shortDateTime(l.captured_offline_at)}</span>
              </div>
              <div style="font-size:13px;margin-top:6px">${esc(l.notes)}</div>
            </div>
          `).join('')}
        </div>
      </div>

      <div style="display:grid;gap:16px;align-content:start">
        <div class="card">
          <div class="section-header"><h3 class="section-title">${ICONS.droplet} Building Tanker Split</h3></div>
          ${d.tanker_splits.map((s) => `
            <div class="timeline-item" style="margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div><strong>${esc(s.building_name)}</strong> • Total ${inr(s.totalTankerCost)} (${inr(s.perRoomShare)}/room)</div>
              <a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl('', buildTankerSplitWhatsappMsg({ split: s, month: d.current_month, businessName: d.owner?.business_name })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp}</a>
            </div>
          `).join('')}
        </div>

        <div class="card">
          <div class="section-header"><h3 class="section-title">🛡️ Watchmen &amp; Gate Security</h3><span class="badge badge-emerald">${(d.staff_members || []).length}</span></div>
          <div class="timeline" style="margin-bottom:10px">
            ${(d.staff_members || []).map((st) => `
              <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <div><strong>${esc(st.display_name)}</strong> (${esc(st.phone_masked)}) • Code: <strong>${esc(st.join_code_hint || '1122')}</strong></div>
                <div style="display:flex;gap:6px">
                  <button class="btn btn-secondary btn-sm" data-reset-staff-pin="${esc(st.assignment_id)}">Reset</button>
                  <button class="btn btn-rose btn-sm" data-revoke-staff="${esc(st.assignment_id)}">Revoke</button>
                </div>
              </div>
            `).join('') || '<p style="font-size:12.5px;color:var(--text-muted)">No guards assigned.</p>'}
          </div>
          <form id="add-staff-form" style="display:grid;gap:8px">
            <div class="form-grid">
              <input id="st-name" placeholder="Guard Name" required />
              <input id="st-phone" placeholder="10-digit Mobile" maxlength="10" required />
              <select id="st-role"><option value="watchman">Watchman</option><option value="cleaner">Building Maintenance</option></select>
              <select id="st-building">${d.buildings.length ? d.buildings.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('') : '<option value="">No building</option>'}</select>
            </div>
            <button class="btn btn-primary btn-sm" type="submit" ${d.buildings.length ? '' : 'disabled'}>Assign Watchman</button>
          </form>
        </div>
      </div>
    </div>
  `;
}

function renderOwnerTicketsTab(d) {
  return `
    <div class="card">
      <div class="section-header"><h3 class="section-title">${ICONS.wrench} Maintenance Tickets</h3><span class="badge badge-amber">${d.kpis.open_tickets} Open</span></div>
      <div class="timeline">
        ${d.tickets.map((t) => `
          <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
            <div>
              <strong>Flat ${esc(t.room_number)} • ${esc(t.title)}</strong>
              <div style="font-size:12px;color:var(--text-muted)">${esc(t.resident_name)} • ${esc(t.category)} • <span class="badge badge-neutral">${esc(t.status)}</span></div>
              ${t.photo_key ? `<img src="${esc(t.photo_key)}" style="margin-top:6px;width:90px;height:64px;object-fit:cover;border-radius:8px" />` : ''}
            </div>
            ${t.status !== 'resolved' ? `<button class="btn btn-emerald btn-sm" data-tkt-status="${esc(t.id)}:resolved">Resolve</button>` : '<span class="badge badge-emerald">Done</span>'}
          </div>
        `).join('') || '<p style="color:var(--text-muted)">No tickets.</p>'}
      </div>
    </div>
  `;
}

function renderOwnerSecurityTab(d) {
  return `
    <div style="display:grid;gap:16px">
      <div class="card">
        <div class="section-header"><h3 class="section-title">${ICONS.db} Isolated SQLite Databases (.db)</h3><span class="badge badge-emerald">Separate DBs</span></div>
        <div class="form-grid">
          ${d.db_isolation_overview.map((dbItem) => `
            <div class="timeline-item" style="border-color:${dbItem.is_active_session ? 'var(--emerald)' : 'var(--border)'}">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <strong>${esc(dbItem.business_name)}</strong>
                <span class="badge ${dbItem.is_active_session ? 'badge-emerald' : 'badge-rose'}">${dbItem.is_active_session ? 'ACTIVE' : 'ISOLATED'}</span>
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-top:4px"><code>${esc(dbItem.db_name)}</code> (${dbItem.size_kb} KB)</div>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="split-2">
        <div class="card">
          <div class="section-header"><h3 class="section-title">${ICONS.receipt} Receipts</h3><button class="btn btn-secondary btn-sm" id="btn-export-ledger">CSV</button></div>
          <div class="timeline">
            ${d.rent_receipts.map((r) => `
              <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <div><strong>${esc(r.receipt_number)}</strong> • #${esc(r.room_number)} (${esc(r.billing_month)})</div>
                <div style="display:flex;gap:6px;align-items:center">
                  <strong class="tabular" style="color:var(--emerald)">${inr(r.total_paid)}</strong>
                  <button class="btn btn-secondary btn-sm" data-view-receipt="${esc(r.id)}">View</button>
                  <button class="btn btn-emerald btn-sm" data-dl-receipt="${esc(r.id)}" data-dl-num="${esc(r.receipt_number)}">PDF</button>
                  <a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl(d.rooms.find((rm) => rm.tenancy?.id === r.tenancy_id)?.tenancy?.head_phone, buildReceiptWhatsappMsg({ rcpt: r, businessName: d.owner?.business_name })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp}</a>
                </div>
              </div>
            `).join('') || '<p style="color:var(--text-muted)">No receipts yet.</p>'}
          </div>
        </div>

        <div class="card">
          <div class="section-header"><h3 class="section-title">${ICONS.lock} Owner MPIN &amp; Devices</h3></div>
          <form id="set-mpin-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
            ${state.user?.has_mpin ? `<input id="mpin-current" type="password" maxlength="6" placeholder="Current MPIN" style="width:120px" required />` : ''}
            <input id="mpin-new" type="password" maxlength="6" pattern="\\d{6}" placeholder="New 6-digit MPIN" style="flex:1;min-width:120px" required />
            <button class="btn btn-primary btn-sm" type="submit">Save MPIN</button>
          </form>
          ${d.trusted_devices.map((dev) => `
            <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
              <span style="font-size:12.5px"><strong>${esc(dev.user_name)}</strong> (${esc(dev.role)})</span>
              <button class="btn btn-rose btn-sm" data-revoke-dev="${esc(dev.id)}">Revoke</button>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;
}

export function renderOwnerApp(renderTopbar, bindTopbarEvents) {
  const d = state.dashboard;
  if (!d) {
    document.getElementById('app').innerHTML = `${renderTopbar()}<div class="main-container">Loading SQLite database…</div>`;
    bindTopbarEvents();
    return;
  }

  const q = state.roomSearch.trim().toLowerCase();
  const roomsFiltered = d.rooms.filter((r) => {
    if (state.selectedBuildingId !== 'all' && r.building_id !== state.selectedBuildingId) return false;
    if (state.roomStatusFilter === 'vacant' && r.status !== 'vacant') return false;
    if (state.roomStatusFilter === 'occupied' && r.status === 'vacant') return false;
    if (state.roomStatusFilter === 'due' && !(r.current_bill && r.current_bill.balance_due > 0)) return false;
    if (state.roomStatusFilter === 'paid' && r.current_bill?.status !== 'paid') return false;
    if (q && !String(r.room_number || '').toLowerCase().includes(q) && !String(r.tenancy?.head_name || '').toLowerCase().includes(q)) return false;
    return true;
  });

  document.getElementById('app').innerHTML = `
    ${renderTopbar()}
    <main class="main-container">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:18px">
        <h1 style="margin:0;font-size:22px">${ICONS.building} ${esc(d.owner.business_name)}</h1>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-secondary btn-sm" id="btn-new-building">${ICONS.plus} Building</button>
          <button class="btn btn-secondary btn-sm" id="btn-add-flat">${ICONS.plus} Flat</button>
          <button class="btn btn-primary btn-sm" id="btn-onboard-tenant">${ICONS.plus} Onboard Tenant</button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label"><span>Collected</span>${ICONS.receipt}</div><div class="kpi-value tabular" style="color:var(--emerald)">${inr(d.kpis.monthly_collected)}</div><div class="kpi-sub">Due: ${inr(d.kpis.monthly_pending)}</div></div>
        <div class="kpi-card"><div class="kpi-label"><span>Occupancy</span>${ICONS.building}</div><div class="kpi-value tabular">${d.kpis.occupancy_pct}%</div><div class="kpi-sub">${d.kpis.occupied_rooms}/${d.kpis.total_rooms} Flats</div></div>
        <div class="kpi-card"><div class="kpi-label"><span>Tickets</span>${ICONS.wrench}</div><div class="kpi-value tabular" style="color:${d.kpis.open_tickets ? 'var(--amber)' : 'var(--emerald)'}">${d.kpis.open_tickets}</div><div class="kpi-sub">Open issues</div></div>
        <div class="kpi-card"><div class="kpi-label"><span>Security Rating</span><span style="color:var(--amber)">${ICONS.star}</span></div><div class="kpi-value tabular">${d.kpis.watchman_avg_rating} / 5</div><div class="kpi-sub">${d.staff_ratings.length} reviews</div></div>
      </div>

      <div class="nav-tabs">
        <button class="nav-tab ${state.ownerTab === 'overview' ? 'active' : ''}" data-otab="overview">${ICONS.home} Flats</button>
        <button class="nav-tab ${state.ownerTab === 'extra' ? 'active' : ''}" data-otab="extra">${ICONS.droplet} Tanker &amp; Extra</button>
        <button class="nav-tab ${state.ownerTab === 'facilities' ? 'active' : ''}" data-otab="facilities">${ICONS.check} Facilities</button>
        <button class="nav-tab ${state.ownerTab === 'watchman' ? 'active' : ''}" data-otab="watchman">${ICONS.shield} Watchman</button>
        <button class="nav-tab ${state.ownerTab === 'tickets' ? 'active' : ''}" data-otab="tickets">${ICONS.wrench} Tickets</button>
        <button class="nav-tab ${state.ownerTab === 'security' ? 'active' : ''}" data-otab="security">${ICONS.lock} Receipts &amp; DB</button>
      </div>

      ${state.ownerTab === 'overview' ? renderOwnerOverviewTab(d, roomsFiltered) : ''}
      ${state.ownerTab === 'extra' ? renderOwnerExtraTab(d) : ''}
      ${state.ownerTab === 'facilities' ? renderOwnerFacilitiesTab(d) : ''}
      ${state.ownerTab === 'watchman' ? renderOwnerWatchmanTab(d) : ''}
      ${state.ownerTab === 'tickets' ? renderOwnerTicketsTab(d) : ''}
      ${state.ownerTab === 'security' ? renderOwnerSecurityTab(d) : ''}
      ${state.selectedRoomId ? renderRoomDrawer(d) : ''}
    </main>
  `;

  bindTopbarEvents();
  document.getElementById('btn-new-building').onclick = openNewBuildingModal;
  document.getElementById('btn-add-flat').onclick = () => { if (!d.buildings.length) return toast('Add a building first.', 'error'); openAddFlatModal(d); };
  document.getElementById('btn-onboard-tenant').onclick = () => openOnboardModal(d);

  const editBldBtn = document.getElementById('btn-edit-building');
  if (editBldBtn) editBldBtn.onclick = () => openEditBuildingModal(d, state.selectedBuildingId !== 'all' ? state.selectedBuildingId : null);

  document.querySelectorAll('[data-otab]').forEach((btn) => { btn.onclick = () => { state.ownerTab = btn.dataset.otab; triggerRender(); }; });
  document.querySelectorAll('[data-bld]').forEach((btn) => { btn.onclick = () => { state.selectedBuildingId = btn.dataset.bld; triggerRender(); }; });
  document.querySelectorAll('[data-open-room]').forEach((btn) => { btn.onclick = () => { state.selectedRoomId = btn.dataset.openRoom; state.drawerTab = 'bill'; triggerRender(); }; });

  const searchInput = document.getElementById('owner-room-search');
  if (searchInput) searchInput.oninput = (e) => { state.roomSearch = e.target.value; triggerRender(); };
  const statusSelect = document.getElementById('owner-status-filter');
  if (statusSelect) statusSelect.onchange = (e) => { state.roomStatusFilter = e.target.value; triggerRender(); };

  const tbForm = document.getElementById('tanker-bill-form');
  if (tbForm) {
    const syncTb = () => {
      const sel = document.getElementById('tb-building');
      const flats = Number(sel?.selectedOptions?.[0]?.dataset.flats || 0);
      const amt = Number(document.getElementById('tb-amount').value || 0);
      document.getElementById('tb-split-preview').textContent = flats > 0 ? `${inr(amt)} ÷ ${flats} = ${inr(Math.round(amt / flats))}/flat` : 'Add flats first';
    };
    document.getElementById('tb-building').onchange = syncTb;
    document.getElementById('tb-amount').oninput = syncTb;
    syncTb();
    tbForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/owner/extra-charges', {
          method: 'POST',
          body: JSON.stringify({
            building_id: document.getElementById('tb-building').value,
            billing_month: document.getElementById('tb-month').value,
            charge_type: 'tanker_bill',
            total_amount: Number(document.getElementById('tb-amount').value),
            title: document.getElementById('tb-title').value
          })
        });
        state.dashboard = res.dashboard;
        toast(`Tanker bill added (${inr(res.extra_charge.per_flat_share)}/flat)`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const xcSplit = document.getElementById('xc-split');
  if (xcSplit) xcSplit.onchange = () => { document.getElementById('xc-room-wrap').style.display = xcSplit.value === 'single_flat' ? '' : 'none'; };
  const xcForm = document.getElementById('extra-charge-form');
  if (xcForm) {
    xcForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/owner/extra-charges', {
          method: 'POST',
          body: JSON.stringify({
            building_id: document.getElementById('xc-building').value,
            billing_month: document.getElementById('xc-month').value,
            charge_type: 'extra',
            split_mode: document.getElementById('xc-split').value,
            room_id: document.getElementById('xc-split').value === 'single_flat' ? document.getElementById('xc-room').value : null,
            total_amount: Number(document.getElementById('xc-amount').value),
            title: document.getElementById('xc-title').value
          })
        });
        state.dashboard = res.dashboard;
        toast('Extra charge saved', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  document.querySelectorAll('[data-del-extra]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/owner/extra-charges/${btn.dataset.delExtra}/delete`, { method: 'POST' });
        state.dashboard = res.dashboard;
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  const cycleBtn = document.getElementById('btn-run-rent-cycle');
  if (cycleBtn) {
    cycleBtn.onclick = async () => {
      try {
        const res = await api('/api/owner/billing/run-cycle', { method: 'POST', body: JSON.stringify({ billing_month: d.current_month, force_all_active: true }) });
        state.dashboard = res.dashboard;
        toast(`Billed ${res.result.processed_count} flat(s)`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const addStaffForm = document.getElementById('add-staff-form');
  if (addStaffForm) {
    addStaffForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/owner/staff', {
          method: 'POST',
          body: JSON.stringify({
            full_name: document.getElementById('st-name').value,
            phone: document.getElementById('st-phone').value,
            role: document.getElementById('st-role').value,
            building_id: document.getElementById('st-building').value
          })
        });
        state.dashboard = res.dashboard;
        toast(`Guard added! Join Code: ${res.staff_join_code}`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  document.querySelectorAll('[data-reset-staff-pin]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api('/api/owner/reset-member-pin', { method: 'POST', body: JSON.stringify({ target_type: 'staff', target_id: btn.dataset.resetStaffPin }) });
        state.dashboard = res.dashboard;
        toast(`New Code: ${res.join_code}`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });
  document.querySelectorAll('[data-revoke-staff]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/owner/staff/${btn.dataset.revokeStaff}/revoke`, { method: 'POST' });
        state.dashboard = res.dashboard;
        toast('Access revoked', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  const mpinForm = document.getElementById('set-mpin-form');
  if (mpinForm) {
    mpinForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/set-mpin', { method: 'POST', body: JSON.stringify({ current_mpin: document.getElementById('mpin-current')?.value, mpin: document.getElementById('mpin-new').value }) });
        state.token = res.token;
        localStorage.setItem('nivas_token', res.token);
        toast('MPIN updated', 'success');
        await triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const exportBtn = document.getElementById('btn-export-ledger');
  if (exportBtn) {
    exportBtn.onclick = async () => {
      const res = await fetch('/api/owner/ledger/export', { headers: { Authorization: `Bearer ${state.token}` } });
      if (!res.ok) return toast('Export failed', 'error');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `nivas-ledger-${d.owner.owner_id}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    };
  }

  document.querySelectorAll('[data-tkt-status]').forEach((btn) => {
    btn.onclick = async () => {
      const [id, status] = btn.dataset.tktStatus.split(':');
      try {
        const res = await api(`/api/owner/tickets/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) });
        state.dashboard = res.dashboard;
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });
  document.querySelectorAll('[data-view-receipt]').forEach((btn) => {
    btn.onclick = () => {
      const rcpt = d.rent_receipts.find((r) => r.id === btn.dataset.viewReceipt);
      if (rcpt) openReceiptModal(rcpt);
    };
  });
  document.querySelectorAll('[data-dl-receipt]').forEach((btn) => {
    btn.onclick = () => downloadReceiptPdf(btn.dataset.dlReceipt, btn.dataset.dlNum);
  });
  document.querySelectorAll('[data-revoke-dev]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/owner/devices/${btn.dataset.revokeDev}/revoke`, { method: 'POST' });
        state.dashboard = res.dashboard;
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  if (state.selectedRoomId) bindDrawerEvents(d, openOnboardModal);
}
