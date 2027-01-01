/**
 * NivasOS Owner Modals (Add/Edit Building, Add Single Flat, Onboard Tenant)
 * ---------------------------------------------------------------------------
 */
import { esc, ICONS, inr } from '../icons.js';
import { api, state, toast, triggerRender } from './state.js';

export function openNewBuildingModal() {
  const modalRoot = document.getElementById('modal-root');
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="nb-backdrop">
      <div class="modal-card" style="width:min(540px,100%)" onclick="event.stopPropagation()">
        <div class="section-header">
          <h3 style="margin:0">${ICONS.building} Add Building • Floors &amp; Flats</h3>
          <button class="btn btn-secondary btn-sm" id="nb-close">${ICONS.x}</button>
        </div>
        <form id="nb-form" style="display:grid;gap:12px">
          <div class="field"><label>Building Name</label><input id="nb-name" placeholder="e.g. Oakwood Heights" required /></div>
          <div class="field"><label>Address</label><input id="nb-addr" placeholder="Koramangala, Bengaluru" required /></div>
          <div class="form-grid">
            <div class="field"><label>Floors</label><input id="nb-floors" type="number" min="1" max="20" value="3" required /></div>
            <div class="field"><label>Flats / Floor</label><input id="nb-flats" type="number" min="1" max="12" value="3" required /></div>
          </div>
          <div class="field">
            <label>Flat Types (Check 1 or more)</label>
            <div style="display:flex;gap:14px;flex-wrap:wrap;padding:6px 0">
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input id="nb-type-1" type="checkbox" value="1BHK" checked style="width:auto" /><span>1. 1BHK</span></label>
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input id="nb-type-2" type="checkbox" value="2BHK" checked style="width:auto" /><span>2. 2BHK</span></label>
              <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input id="nb-type-3" type="checkbox" value="3BHK" style="width:auto" /><span>3. 3BHK</span></label>
            </div>
          </div>
          <div id="nb-preview" class="timeline-item" style="font-size:12px;max-height:130px;overflow-y:auto"></div>
          <button class="btn btn-primary" type="submit">Save Building &amp; Flats</button>
        </form>
      </div>
    </div>
  `;
  const getSelectedTypes = () => ['nb-type-1', 'nb-type-2', 'nb-type-3'].map((id) => document.getElementById(id)).filter((el) => el?.checked).map((el) => el.value);
  const updateNbPreview = () => {
    const floors = Math.min(20, Math.max(1, Number(document.getElementById('nb-floors').value || 1)));
    const flats = Math.min(12, Math.max(1, Number(document.getElementById('nb-flats').value || 1)));
    const selectedTypes = getSelectedTypes();
    if (!selectedTypes.length) {
      document.getElementById('nb-preview').innerHTML = `<span style="color:var(--rose)">Select at least 1BHK, 2BHK, or 3BHK.</span>`;
      return;
    }
    const lines = [];
    for (let f = 1; f <= Math.min(floors, 4); f += 1) {
      const items = [];
      for (let j = 1; j <= flats; j += 1) items.push(`${f}${String(j).padStart(2, '0')} (${selectedTypes[(f + j - 2) % selectedTypes.length]})`);
      lines.push(`<div><strong>Floor ${f}:</strong> ${items.join(', ')}</div>`);
    }
    document.getElementById('nb-preview').innerHTML = `<div style="font-weight:700;margin-bottom:4px">${floors * flats} Flats (${selectedTypes.join(', ')})</div>${lines.join('')}`;
  };
  ['nb-floors', 'nb-flats', 'nb-type-1', 'nb-type-2', 'nb-type-3'].forEach((id) => {
    document.getElementById(id).addEventListener('input', updateNbPreview);
    document.getElementById(id).addEventListener('change', updateNbPreview);
  });
  updateNbPreview();

  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('nb-backdrop').onclick = close;
  document.getElementById('nb-close').onclick = close;
  document.getElementById('nb-form').onsubmit = async (e) => {
    e.preventDefault();
    const selectedTypes = getSelectedTypes();
    if (!selectedTypes.length) return toast('Select at least one flat type.', 'error');
    try {
      const res = await api('/api/owner/buildings', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('nb-name').value,
          address: document.getElementById('nb-addr').value,
          total_floors: Number(document.getElementById('nb-floors').value),
          flats_per_floor: Number(document.getElementById('nb-flats').value),
          selected_unit_types: selectedTypes
        })
      });
      state.dashboard = res.dashboard;
      close();
      toast('Building & flats created', 'success');
      triggerRender();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

export function openEditBuildingModal(d, preselectBuildingId = null) {
  if (!d.buildings?.length) return toast('No buildings to edit yet.', 'error');
  let currentId = preselectBuildingId || d.buildings[0].id;
  const modalRoot = document.getElementById('modal-root');

  const renderEditModal = () => {
    const b = d.buildings.find((x) => x.id === currentId) || d.buildings[0];
    const bRooms = d.rooms.filter((r) => r.building_id === b.id);
    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="eb-backdrop">
        <div class="modal-card" style="width:min(580px,100%)" onclick="event.stopPropagation()">
          <div class="section-header">
            <h3 style="margin:0">${ICONS.building} Edit Building &amp; Flats</h3>
            <button class="btn btn-secondary btn-sm" id="eb-close">${ICONS.x}</button>
          </div>
          <form id="eb-form" style="display:grid;gap:12px">
            <div class="field"><label>Building</label><select id="eb-select">${d.buildings.map((x) => `<option value="${esc(x.id)}" ${x.id === b.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
            <div class="form-grid">
              <div class="field"><label>Name</label><input id="eb-name" value="${esc(b.name)}" required /></div>
              <div class="field"><label>Floors</label><input id="eb-floors" type="number" min="1" max="30" value="${b.total_floors}" required /></div>
            </div>
            <div class="field"><label>Address</label><input id="eb-addr" value="${esc(b.address)}" required /></div>
            <div class="field">
              <label>Tanker Split Rule</label>
              <select id="eb-water">
                <option value="equal_occupied" ${b.water_split_rule !== 'per_head' ? 'selected' : ''}>Equal Split Across Flats</option>
                <option value="per_head" ${b.water_split_rule === 'per_head' ? 'selected' : ''}>Per-Head Split</option>
              </select>
            </div>
            <div class="timeline" style="max-height:180px;overflow-y:auto">
              ${bRooms.map((r) => `
                <div class="timeline-item" style="display:flex;align-items:center;gap:8px;justify-content:space-between">
                  <span style="font-size:12.5px">Fl ${r.floor_number}</span>
                  <input data-eb-room-num="${esc(r.id)}" value="${esc(r.room_number)}" style="width:90px" />
                  <select data-eb-room-type="${esc(r.id)}" style="width:95px">
                    ${['1BHK', '2BHK', '3BHK'].map((u) => `<option value="${u}" ${r.unit_type === u ? 'selected' : ''}>${u}</option>`).join('')}
                  </select>
                  ${r.status === 'vacant' ? `<button type="button" class="btn btn-rose btn-sm" data-del-flat="${esc(r.id)}">Remove</button>` : `<span class="badge badge-neutral">${esc(r.status)}</span>`}
                </div>
              `).join('') || '<div style="font-size:12.5px;color:var(--text-muted)">No flats yet.</div>'}
            </div>
            <button class="btn btn-primary" type="submit">Save Changes</button>
          </form>
        </div>
      </div>
    `;
    const close = () => { modalRoot.innerHTML = ''; };
    document.getElementById('eb-backdrop').onclick = close;
    document.getElementById('eb-close').onclick = close;
    document.getElementById('eb-select').onchange = (e) => { currentId = e.target.value; renderEditModal(); };
    document.querySelectorAll('[data-del-flat]').forEach((btn) => {
      btn.onclick = async () => {
        try {
          const res = await api(`/api/owner/rooms/${btn.dataset.delFlat}/delete`, { method: 'POST' });
          state.dashboard = res.dashboard;
          d = res.dashboard;
          toast('Vacant flat removed', 'success');
          renderEditModal();
          triggerRender();
        } catch (err) { toast(err.message, 'error'); }
      };
    });
    document.getElementById('eb-form').onsubmit = async (e) => {
      e.preventDefault();
      const room_updates = bRooms.map((r) => ({
        id: r.id,
        room_number: document.querySelector(`[data-eb-room-num="${r.id}"]`)?.value.trim() || r.room_number,
        unit_type: document.querySelector(`[data-eb-room-type="${r.id}"]`)?.value || r.unit_type
      }));
      try {
        const res = await api(`/api/owner/buildings/${b.id}/update`, {
          method: 'POST',
          body: JSON.stringify({
            name: document.getElementById('eb-name').value,
            address: document.getElementById('eb-addr').value,
            total_floors: Number(document.getElementById('eb-floors').value),
            water_split_rule: document.getElementById('eb-water').value,
            room_updates
          })
        });
        state.dashboard = res.dashboard;
        close();
        toast(`Updated ${res.building.name}`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  };
  renderEditModal();
}

export function openAddFlatModal(d) {
  const modalRoot = document.getElementById('modal-root');
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="af-backdrop">
      <div class="modal-card" style="width:min(420px,100%)" onclick="event.stopPropagation()">
        <div class="section-header"><h3 style="margin:0">${ICONS.plus} Add Flat</h3><button class="btn btn-secondary btn-sm" id="af-close">${ICONS.x}</button></div>
        <form id="af-form" style="display:grid;gap:12px">
          <div class="field"><label>Building</label><select id="af-building">${d.buildings.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select></div>
          <div class="form-grid">
            <div class="field"><label>Floor</label><input id="af-floor" type="number" min="1" max="30" value="1" required /></div>
            <div class="field"><label>Flat #</label><input id="af-room" placeholder="e.g. 103" required /></div>
          </div>
          <div class="field"><label>Type</label><select id="af-type"><option value="1BHK">1BHK</option><option value="2BHK">2BHK</option><option value="3BHK">3BHK</option></select></div>
          <button class="btn btn-primary" type="submit">Add Flat</button>
        </form>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('af-backdrop').onclick = close;
  document.getElementById('af-close').onclick = close;
  document.getElementById('af-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api(`/api/owner/buildings/${document.getElementById('af-building').value}/rooms`, {
        method: 'POST',
        body: JSON.stringify({
          floor_number: Number(document.getElementById('af-floor').value),
          room_number: document.getElementById('af-room').value.trim(),
          unit_type: document.getElementById('af-type').value
        })
      });
      state.dashboard = res.dashboard;
      close();
      toast(`Added Flat ${res.room.room_number}`, 'success');
      triggerRender();
    } catch (err) { toast(err.message, 'error'); }
  };
}

export function openOnboardModal(d) {
  const vacantRooms = d.rooms.filter((r) => r.status === 'vacant');
  if (!vacantRooms.length) return toast('No vacant flats available.', 'error');
  const modalRoot = document.getElementById('modal-root');
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="ob-backdrop">
      <div class="modal-card" style="width:min(760px,100%)" onclick="event.stopPropagation()">
        <div class="section-header"><h3 style="margin:0">${ICONS.users} Onboard Tenant</h3><button class="btn btn-secondary btn-sm" id="ob-close">${ICONS.x}</button></div>
        <form id="ob-form" style="display:grid;gap:10px">
          <div class="form-grid">
            <div class="field"><label>Vacant Flat</label><select id="ob-room">${vacantRooms.map((r) => `<option value="${esc(r.id)}">Flat ${esc(r.room_number)} (${esc(r.unit_type)})</option>`).join('')}</select></div>
            <div class="field"><label>Rent Cycle Day</label><input id="ob-cycle" type="number" min="1" max="28" value="5" required /></div>
            <div class="field"><label>Tenant Name</label><input id="ob-name" placeholder="Full Name" required /></div>
            <div class="field"><label>Mobile (10 digits)</label><input id="ob-phone" type="tel" maxlength="10" placeholder="98XXXXXXXX" required /></div>
            <div class="field"><label>Monthly Rent (₹)</label><input id="ob-rent" type="number" value="15000" required /></div>
            <div class="field"><label>Monthly Maintenance (₹)</label><input id="ob-maint" type="number" min="0" value="500" required /></div>
            <div class="field"><label>Security Deposit (₹)</label><input id="ob-dep" type="number" value="30000" required /></div>
            <div class="field"><label>Lock-In (Months)</label><input id="ob-lock" type="number" value="6" min="0" /></div>
            <div class="field">
              <label>Electricity Mode</label>
              <select id="ob-elec">
                <option value="not_included">Unit Not Included in Rent (Separate)</option>
                <option value="included_in_rent">Unit Included in Rent</option>
              </select>
            </div>
            <div class="field" id="ob-meter-no-wrap"><label>Meter Number</label><input id="ob-meter-no" value="MTR-101" /></div>
            <div class="field" id="ob-opening-wrap"><label>Last Meter Reading</label><input id="ob-opening" type="number" value="1100" /></div>
            <div class="field" id="ob-rate-wrap"><label>Rate (₹/kWh)</label><input id="ob-rate" type="number" step="0.5" value="8" /></div>
          </div>
          <div id="ob-preview" class="timeline-item" style="font-size:12.5px"></div>
          <button class="btn btn-primary" type="submit">Save Tenant &amp; Generate Join Code</button>
        </form>
      </div>
    </div>
  `;

  const syncElec = () => {
    const isSep = document.getElementById('ob-elec').value === 'not_included';
    document.getElementById('ob-meter-no-wrap').style.display = isSep ? '' : 'none';
    document.getElementById('ob-opening-wrap').style.display = isSep ? '' : 'none';
    document.getElementById('ob-rate-wrap').style.display = isSep ? '' : 'none';
    const rent = Number(document.getElementById('ob-rent').value || 0);
    const maint = Number(document.getElementById('ob-maint').value || 0);
    document.getElementById('ob-preview').innerHTML = `Base Rent <strong>${inr(rent)}</strong> + Maintenance <strong>${inr(maint)}</strong> • ${isSep ? 'Separate Metered Electricity' : 'Electricity Included'}`;
  };
  modalRoot.querySelectorAll('input, select').forEach((el) => el.addEventListener('input', syncElec));
  syncElec();

  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('ob-backdrop').onclick = close;
  document.getElementById('ob-close').onclick = close;
  document.getElementById('ob-form').onsubmit = async (e) => {
    e.preventDefault();
    const elecMode = document.getElementById('ob-elec').value;
    const isSep = elecMode === 'not_included';
    const openVal = Number(document.getElementById('ob-opening').value || 0);
    try {
      const res = await api('/api/owner/onboard-tenant', {
        method: 'POST',
        body: JSON.stringify({
          room_id: document.getElementById('ob-room').value,
          head_name: document.getElementById('ob-name').value,
          head_phone: document.getElementById('ob-phone').value,
          rent_cycle_day: Number(document.getElementById('ob-cycle').value),
          base_rent: Number(document.getElementById('ob-rent').value),
          monthly_maintenance: Number(document.getElementById('ob-maint').value),
          security_deposit: Number(document.getElementById('ob-dep').value),
          lock_in_months: Number(document.getElementById('ob-lock').value),
          electricity_mode: elecMode,
          meter_number: isSep ? document.getElementById('ob-meter-no').value.trim() : '',
          last_meter_reading: isSep ? openVal : 0,
          opening_meter_units: isSep ? openVal : 0,
          per_unit_rate: isSep ? Number(document.getElementById('ob-rate').value) : 0,
          water_tanker_split_enabled: true
        })
      });
      state.dashboard = res.dashboard;
      close();
      toast(`Tenant invited! 4-digit Join Code: ${res.join_code}`, 'success');
      triggerRender();
    } catch (err) { toast(err.message, 'error'); }
  };
}
