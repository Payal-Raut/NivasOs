/**
 * NivasOS Owner Flat Slide-Over Drawer
 * ---------------------------------------------------------------------------
 * Displays per-flat Rent Breakdown, AI Photo Meter Extraction, WhatsApp
 * Bill/Receipt Sharing, Payment Receipt History, 1 Past Resident,
 * Live-Edit Terms Versioning, Step-Up KYC MPIN Reveal, and Move-Out.
 */
import { esc, ICONS, inr, shortDate, shortDateTime } from '../icons.js';
import {
  api,
  buildBillWhatsappMsg,
  buildReceiptWhatsappMsg,
  readImageFileAsDataUrl,
  state,
  toast,
  triggerRender,
  whatsappUrl
} from './state.js';
import { downloadReceiptPdf, openReceiptModal } from './modals.js';

function renderDrawerBillTab(room) {
  const bill = room.current_bill;
  const t = room.tenancy;
  const prevUnits = bill.previous_units;
  const rate = bill.per_unit_rate;
  const isMetered = bill.electricity_mode === 'not_included' || bill.electricity_mode === 'metered';

  return `
    <div style="display:grid;gap:14px">
      <div class="card">
        <div class="section-header">
          <h4 class="section-title">${ICONS.receipt} Cycle Bill (${esc(bill.billing_month)})</h4>
          <span class="badge ${bill.status === 'paid' ? 'badge-emerald' : 'badge-amber'}">${esc(bill.status.toUpperCase())} • v${bill.terms_version}</span>
        </div>
        <div style="display:grid;gap:8px;font-size:13.5px">
          <div style="display:flex;justify-content:space-between"><span>🏠 Base Rent</span><strong class="tabular">${inr(bill.base_rent)}</strong></div>
          <div style="display:flex;justify-content:space-between">
            <span>⚡ Electricity (${isMetered ? `${bill.meter_number ? `${esc(bill.meter_number)} • ` : ''}${bill.units_consumed} kWh × ₹${rate}` : 'Included'})</span>
            <strong class="tabular">${inr(bill.electricity_charge)}</strong>
          </div>
          <div style="display:flex;justify-content:space-between"><span>🛠️ Maintenance</span><strong class="tabular">${inr(bill.monthly_maintenance || 0)}</strong></div>
          <div style="display:flex;justify-content:space-between"><span>🛡️ Watchman</span><strong class="tabular">${inr(bill.watchman_charge)}</strong></div>
          <div style="display:flex;justify-content:space-between"><span>💧 Tanker Split</span><strong class="tabular">${inr(bill.water_tanker_share)}</strong></div>
          <div style="display:flex;justify-content:space-between"><span>🧪 Pest Control</span><strong class="tabular">${inr(bill.pest_control_charge)}</strong></div>
          ${(bill.extra_charges_total || 0) > 0 ? `<div style="display:flex;justify-content:space-between"><span>➕ Extra</span><strong class="tabular">${inr(bill.extra_charges_total)}</strong></div>` : ''}
          <div style="display:flex;justify-content:space-between;padding-top:10px;border-top:1px solid var(--border);font-size:15px">
            <strong>Total Due</strong>
            <strong class="tabular" style="color:var(--emerald)">${inr(bill.total_due)}</strong>
          </div>
        </div>
        ${bill.balance_due > 0 ? `
          <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
            <button class="btn btn-emerald" id="btn-approve-payment">${ICONS.receipt} Mark Paid (${inr(bill.balance_due)})</button>
            <a class="btn btn-secondary" href="${esc(whatsappUrl(t.head_phone, buildBillWhatsappMsg({ businessName: state.dashboard?.owner?.business_name, room, bill })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} Remind on WhatsApp</a>
          </div>
        ` : `<div class="badge badge-emerald" style="margin-top:12px">${ICONS.check} Paid in Full</div>`}
      </div>

      ${isMetered ? `
        <div class="card">
          <div class="section-header">
            <h4 class="section-title">${ICONS.zap} Electric Meter ${bill.meter_number ? `(${esc(bill.meter_number)})` : ''}</h4>
            <span class="badge badge-sky">Prev: ${prevUnits} kWh</span>
          </div>

          <div class="ai-scan-box" style="margin-bottom:12px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <strong style="font-size:12.5px;display:flex;align-items:center;gap:6px">${ICONS.sparkles} AI Meter Photo Reader</strong>
              <label class="btn btn-primary btn-sm" style="cursor:pointer;margin:0">
                ${ICONS.camera} Capture / Upload Meter Photo
                <input id="owner-meter-photo" type="file" accept="image/*" capture="environment" style="display:none" />
              </label>
            </div>
            <div id="owner-ai-status" style="font-size:11.5px;color:var(--text-muted)">Take a photo of the electric meter—AI will extract the kWh number automatically.</div>
          </div>

          <form id="meter-capture-form" style="display:grid;gap:10px">
            <div class="form-grid">
              <div class="field"><label>Last Reading (kWh)</label><input type="number" value="${prevUnits}" disabled /></div>
              <div class="field"><label>Current Reading (kWh)</label><input id="meter-current-input" type="number" step="0.5" min="${prevUnits}" value="${Math.max(prevUnits + 120, bill.current_units)}" required /></div>
            </div>
            <input type="hidden" id="meter-photo-key" value="" />
            <input type="hidden" id="meter-ai-flag" value="false" />
            <div id="live-meter-preview" class="badge badge-neutral" style="padding:7px 10px">(${Math.max(prevUnits + 120, bill.current_units)} − ${prevUnits}) × ₹${rate}</div>
            <button class="btn btn-primary" type="submit">${ICONS.check} Save Meter Reading &amp; Bill</button>
          </form>
        </div>
      ` : ''}

      <div class="card">
        <div class="section-header">
          <h4 class="section-title">${ICONS.receipt} Receipt History</h4>
          <span class="badge badge-neutral">${(room.receipts || []).length}</span>
        </div>
        <div class="timeline">
          ${(room.receipts || []).map((r) => `
            <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <div>
                <strong>${esc(r.receipt_number)}</strong> • ${esc(r.billing_month)}
                <div style="font-size:11.5px;color:var(--text-muted)">${shortDateTime(r.issued_at)}</div>
              </div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <strong class="tabular" style="color:var(--emerald)">${inr(r.total_paid)}</strong>
                <button class="btn btn-secondary btn-sm" data-view-receipt="${esc(r.id)}">View</button>
                <button class="btn btn-emerald btn-sm" data-dl-receipt="${esc(r.id)}" data-dl-num="${esc(r.receipt_number)}">PDF</button>
                <a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl(t?.head_phone, buildReceiptWhatsappMsg({ rcpt: r, businessName: state.dashboard?.owner?.business_name })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp}</a>
              </div>
            </div>
          `).join('') || '<div style="font-size:12.5px;color:var(--text-muted)">No receipts yet.</div>'}
        </div>
      </div>

      ${room.previous_resident ? `
        <div class="card">
          <div class="section-header"><h4 class="section-title">1 Past Resident</h4><span class="badge badge-neutral">Previous</span></div>
          <div style="font-size:12.5px;color:var(--text-muted)">
            <strong>${esc(room.previous_resident.resident_name)}</strong> (${esc(room.previous_resident.move_in_date)} → ${esc(room.previous_resident.move_out_date || 'Moved Out')})
            ${room.previous_resident.last_meter_reading !== null ? ` • Meter: <strong>${room.previous_resident.last_meter_reading} kWh</strong>` : ''}
          </div>
        </div>
      ` : ''}
    </div>
  `;
}

function renderDrawerVersioningTab(room) {
  const terms = room.active_terms;
  const isMetered = terms.electricity_mode === 'not_included' || terms.electricity_mode === 'metered';
  return `
    <div style="display:grid;gap:14px">
      <div class="card">
        <div class="section-header"><h4 class="section-title">Live-Edit Terms (Versioned)</h4><span class="badge badge-sky">v${terms.version_num}</span></div>
        <form id="version-edit-form" style="display:grid;gap:10px">
          <div class="form-grid">
            <div class="field"><label>Base Rent (₹)</label><input id="ve-rent" type="number" value="${terms.base_rent}" required /></div>
            <div class="field"><label>Maintenance (₹)</label><input id="ve-maint" type="number" min="0" value="${terms.monthly_maintenance || 0}" required /></div>
            <div class="field"><label>Effective From</label><input id="ve-date" type="date" value="2027-01-01" required /></div>
            <div class="field">
              <label>Electricity</label>
              <select id="ve-elec-mode">
                <option value="not_included" ${isMetered ? 'selected' : ''}>Separate Bill</option>
                <option value="included_in_rent" ${!isMetered ? 'selected' : ''}>Included in Rent</option>
              </select>
            </div>
            <div class="field"><label>Meter #</label><input id="ve-meter-no" value="${esc(terms.meter_number || '')}" /></div>
            <div class="field"><label>Last Reading</label><input id="ve-last-reading" type="number" value="${terms.last_meter_reading || 0}" /></div>
            <div class="field"><label>Rate (₹/kWh)</label><input id="ve-rate" type="number" step="0.5" value="${isMetered ? terms.per_unit_rate : 0}" /></div>
            <div class="field">
              <label>Watchman</label>
              <select id="ve-watch-mode">
                <option value="included" ${terms.watchman_fee_mode === 'included' ? 'selected' : ''}>Included</option>
                <option value="extra" ${terms.watchman_fee_mode === 'extra' ? 'selected' : ''}>Extra</option>
              </select>
            </div>
            <div class="field"><label>Watchman Fee (₹)</label><input id="ve-watch-fee" type="number" value="${terms.watchman_fee}" /></div>
            <div class="field"><label>Pest Control (₹)</label><input id="ve-pest" type="number" value="${terms.pest_control_charge}" /></div>
            <div class="field">
              <label>Tanker Split</label>
              <select id="ve-tanker"><option value="true" ${terms.water_tanker_split_enabled ? 'selected' : ''}>Enabled</option><option value="false" ${!terms.water_tanker_split_enabled ? 'selected' : ''}>Exempt</option></select>
            </div>
          </div>
          <div class="field"><label>Change Reason</label><input id="ve-reason" placeholder="e.g. Initial rent configuration" required /></div>
          <button class="btn btn-primary" type="submit">Save Terms Version</button>
        </form>
      </div>

      <div class="card">
        <h4 class="section-title" style="margin-bottom:10px">Family Contacts</h4>
        <div class="timeline" style="margin-bottom:10px">
          ${room.family_members.map((f) => `<div class="timeline-item" style="display:flex;justify-content:space-between"><span><strong>${esc(f.full_name)}</strong> (${esc(f.relation)})</span><span style="font-size:12px;color:var(--text-muted)">${esc(f.phone_masked)}</span></div>`).join('') || '<div style="font-size:12px;color:var(--text-muted)">None yet.</div>'}
        </div>
        <form id="add-family-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <input id="fam-name" placeholder="Name" style="flex:1;min-width:110px" required />
          <input id="fam-rel" placeholder="Relation" style="width:100px" required />
          <input id="fam-phone" placeholder="Mobile" style="width:115px" required />
          <button class="btn btn-secondary btn-sm" type="submit">Add</button>
        </form>
      </div>
    </div>
  `;
}

function renderDrawerKycTab(room) {
  const ho = room.handover_checklists[0];
  return `
    <div style="display:grid;gap:14px">
      <div class="card">
        <div class="section-header"><h4 class="section-title">${ICONS.lock} Encrypted KYC</h4><span class="badge badge-amber">MPIN Protected</span></div>
        <div class="timeline">
          ${room.kyc_documents.map((k) => {
            const rev = state.revealedKyc[k.id];
            return `
              <div class="timeline-item">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                  <div>
                    <strong>${esc(k.member_name)}</strong> • <span class="badge badge-neutral">${esc(k.doc_type.toUpperCase())}</span>
                    <div style="font-size:13px;margin-top:4px">${esc(rev ? rev.number : k.doc_number_masked)}</div>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    ${k.verified_by_owner_at ? `<span class="badge badge-emerald">Verified</span>` : `<button class="btn btn-emerald btn-sm" data-verify-kyc="${esc(k.id)}">Verify</button>`}
                    ${!rev ? `<button class="btn btn-secondary btn-sm" data-reveal-kyc="${esc(k.id)}">${ICONS.lock} Unlock</button>` : `<a class="btn btn-secondary btn-sm" href="${esc(rev.signedUrl)}" target="_blank" rel="noopener">PDF</a>`}
                  </div>
                </div>
              </div>
            `;
          }).join('') || '<p style="color:var(--text-muted);font-size:13px">Awaiting KYC.</p>'}
        </div>
      </div>

      <div class="card">
        <div class="section-header">
          <h4 class="section-title">${ICONS.check} Given Facilities</h4>
          <span class="badge ${ho ? 'badge-emerald' : 'badge-amber'}">${ho ? 'Submitted' : 'Pending'}</span>
        </div>
        ${ho ? `
          <div class="amenity-chips">
            <span class="chip">🎨 Color: ${ho.facilities?.color_given_by_owner ? 'Yes' : 'No'}</span>
            <span class="chip">🧪 Pest: ${ho.facilities?.pest_control_done ? 'Yes' : 'No'}</span>
            <span class="chip">🌀 Fans: ${ho.facilities?.fans_count ?? ho.fans_count}</span>
            <span class="chip">💡 Lights: ${ho.facilities?.lights_count ?? ho.bulbs_count}</span>
            <span class="chip">💧 RO: ${ho.facilities?.ro_filter ? 'Yes' : 'No'}</span>
            <span class="chip">🔥 Geyser: ${ho.facilities?.geyser ? 'Yes' : 'No'}</span>
            <span class="chip">🔌 Switches: ${ho.facilities?.all_switches_working ? 'OK' : 'Check'}</span>
          </div>
          ${ho.photos?.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${ho.photos.map((p) => `<img src="${esc(p)}" style="width:90px;height:68px;object-fit:cover;border-radius:8px;border:1px solid var(--border)" />`).join('')}</div>` : ''}
        ` : `<p style="color:var(--text-muted);font-size:13px">Pending Resident verification.</p>`}
        <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:12.5px">Join Code: <strong>${esc(room.tenancy.invite_code_plain_hint)}</strong></span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl(room.tenancy.head_phone, `Hi ${room.tenancy.head_name}, login to NivasOS as Resident with Join Code: ${room.tenancy.invite_code_plain_hint}`))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} Share Code</a>
            <button class="btn btn-secondary btn-sm" data-reset-tenancy-pin="${esc(room.tenancy.id)}">Reset Code</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderDrawerMoveOutTab(room) {
  const t = room.tenancy;
  const lastUnits = room.meter_readings[0]?.current_units || 0;
  return `
    <div class="card">
      <div class="section-header"><h4 class="section-title">Move-Out Settlement</h4><span class="badge badge-sky">Deposit ${inr(t.security_deposit)}</span></div>
      <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:10px">Lock-In Till: <strong>${shortDate(t.lock_in_end_date)}</strong></div>
      <form id="moveout-form" style="display:grid;gap:10px">
        <div class="form-grid">
          <div class="field"><label>Move-Out Date</label><input id="mo-date" type="date" value="2026-12-20" required /></div>
          <div class="field"><label>Final Meter (Prev: ${lastUnits})</label><input id="mo-units" type="number" min="${lastUnits}" value="${lastUnits + 65}" required /></div>
          <div class="field"><label>Deductions (₹)</label><input id="mo-deduction" type="number" value="1500" /></div>
          <div class="field"><label>Lock-In</label><select id="mo-waive"><option value="false">Enforce Penalty if Early</option><option value="true">Owner Mutual Waiver</option></select></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-secondary" type="submit">Preview</button>
          <button class="btn btn-primary" type="button" id="mo-confirm">Confirm &amp; Close Tenancy</button>
          <button class="btn btn-rose" type="button" id="mo-notice">Mark Notice</button>
        </div>
        <div id="mo-result"></div>
      </form>
    </div>
  `;
}

export function renderRoomDrawer(d) {
  const room = d.rooms.find((r) => r.id === state.selectedRoomId);
  if (!room) return '';
  return `
    <div class="drawer-backdrop" id="drawer-backdrop">
      <div class="drawer-panel" onclick="event.stopPropagation()">
        <div class="drawer-header">
          <div>
            <div style="font-size:12px;color:var(--text-muted)">${esc(room.building_name)} • ${esc(room.unit_type)} • Fl ${room.floor_number}</div>
            <h3 style="margin:2px 0 0">Flat ${esc(room.room_number)} ${room.tenancy ? `• ${esc(room.tenancy.head_name)}` : '• Vacant'}</h3>
          </div>
          <button class="btn btn-secondary btn-sm" id="drawer-close">${ICONS.x}</button>
        </div>
        <div class="drawer-body">
          ${!room.tenancy ? `
            <div class="card">
              <h4>Flat ${esc(room.room_number)} is Vacant</h4>
              <p style="font-size:13px;color:var(--text-muted)">Wait for Operator linking or assign directly:</p>
              <button class="btn btn-primary btn-sm" id="drawer-onboard-btn">${ICONS.plus} Onboard Tenant</button>
              ${room.status === 'vacant' ? `<button class="btn btn-rose btn-sm" id="drawer-del-flat" style="margin-left:8px">Remove Flat</button>` : ''}
            </div>
          ` : `
            <div class="nav-tabs" style="margin-bottom:16px">
              <button class="nav-tab ${state.drawerTab === 'bill' ? 'active' : ''}" data-dtab="bill">💳 Bill &amp; AI Meter</button>
              <button class="nav-tab ${state.drawerTab === 'versioning' ? 'active' : ''}" data-dtab="versioning">📝 Edit Terms</button>
              <button class="nav-tab ${state.drawerTab === 'kyc' ? 'active' : ''}" data-dtab="kyc">🔐 KYC &amp; Facilities</button>
              <button class="nav-tab ${state.drawerTab === 'moveout' ? 'active' : ''}" data-dtab="moveout">📦 Move-Out</button>
            </div>
            ${state.drawerTab === 'bill' ? renderDrawerBillTab(room) : ''}
            ${state.drawerTab === 'versioning' ? renderDrawerVersioningTab(room) : ''}
            ${state.drawerTab === 'kyc' ? renderDrawerKycTab(room) : ''}
            ${state.drawerTab === 'moveout' ? renderDrawerMoveOutTab(room) : ''}
          `}
        </div>
      </div>
    </div>
  `;
}

export function bindDrawerEvents(d, openOnboardModalFn) {
  const closeDrawer = () => { state.selectedRoomId = null; triggerRender(); };
  const backdrop = document.getElementById('drawer-backdrop');
  if (!backdrop) return;
  backdrop.onclick = closeDrawer;
  document.getElementById('drawer-close').onclick = closeDrawer;

  document.querySelectorAll('[data-dtab]').forEach((btn) => {
    btn.onclick = () => { state.drawerTab = btn.dataset.dtab; triggerRender(); };
  });

  const room = d.rooms.find((r) => r.id === state.selectedRoomId);
  if (!room) return;

  const onboardVacant = document.getElementById('drawer-onboard-btn');
  if (onboardVacant) onboardVacant.onclick = () => { closeDrawer(); openOnboardModalFn(d); };

  const delBtn = document.getElementById('drawer-del-flat');
  if (delBtn) {
    delBtn.onclick = async () => {
      try {
        const res = await api(`/api/owner/rooms/${room.id}/delete`, { method: 'POST' });
        state.dashboard = res.dashboard;
        state.selectedRoomId = null;
        toast(`Flat ${room.room_number} removed`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  if (!room.tenancy) return;

  // AI Meter Photo Extraction
  const photoInput = document.getElementById('owner-meter-photo');
  if (photoInput) {
    photoInput.onchange = async () => {
      const file = photoInput.files?.[0];
      if (!file) return;
      const statusEl = document.getElementById('owner-ai-status');
      statusEl.textContent = 'Scanning meter digits with AI…';
      try {
        const dataUrl = await readImageFileAsDataUrl(file);
        const mediaRes = await api('/api/media/upload', { method: 'POST', body: JSON.stringify({ category: `meter_${room.room_number}`, data_url: dataUrl }) });
        const aiRes = await api('/api/ai/extract-meter', {
          method: 'POST',
          body: JSON.stringify({ image_data_url: dataUrl, previous_units: room.current_bill.previous_units, file_name: file.name })
        });
        const curInput = document.getElementById('meter-current-input');
        curInput.value = aiRes.extracted_units;
        curInput.dispatchEvent(new Event('input'));
        document.getElementById('meter-photo-key').value = mediaRes.url;
        document.getElementById('meter-ai-flag').value = 'true';
        statusEl.innerHTML = `<span class="badge badge-emerald">AI Extracted: ${aiRes.extracted_units} kWh</span> ${esc(aiRes.note)}`;
        toast(`AI extracted ${aiRes.extracted_units} kWh! Confirm & save.`, 'success');
      } catch (err) {
        statusEl.textContent = err.message;
        toast(err.message, 'error');
      }
    };
  }

  const meterInput = document.getElementById('meter-current-input');
  if (meterInput) {
    meterInput.oninput = () => {
      const prev = room.current_bill.previous_units;
      const rate = room.current_bill.per_unit_rate;
      const units = Math.max(0, Number(meterInput.value || prev) - prev);
      document.getElementById('live-meter-preview').textContent = `(${meterInput.value} − ${prev}) = ${units} kWh × ₹${rate} = ${inr(Math.round(units * rate))}`;
    };
  }

  const meterForm = document.getElementById('meter-capture-form');
  if (meterForm) {
    meterForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api(`/api/owner/tenancies/${room.tenancy.id}/meter-reading`, {
          method: 'POST',
          body: JSON.stringify({
            current_units: Number(meterInput.value),
            billing_month: d.current_month,
            photo_key: document.getElementById('meter-photo-key')?.value || null,
            ai_extracted: document.getElementById('meter-ai-flag')?.value === 'true'
          })
        });
        state.dashboard = res.dashboard;
        toast(`Meter saved & bill updated (${inr(res.bill.total_due)})`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const approveBtn = document.getElementById('btn-approve-payment');
  if (approveBtn) {
    approveBtn.onclick = async () => {
      try {
        const res = await api(`/api/owner/tenancies/${room.tenancy.id}/mark-paid`, { method: 'POST', body: JSON.stringify({ billing_month: d.current_month }) });
        state.dashboard = res.dashboard;
        toast(`Receipt ${res.receipt.receipt_number} issued`, 'success');
        triggerRender();
        openReceiptModal(res.receipt);
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const verForm = document.getElementById('version-edit-form');
  if (verForm) {
    verForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api(`/api/owner/tenancies/${room.tenancy.id}/terms`, {
          method: 'POST',
          body: JSON.stringify({
            base_rent: Number(document.getElementById('ve-rent').value),
            monthly_maintenance: Number(document.getElementById('ve-maint').value),
            effective_from: document.getElementById('ve-date').value,
            electricity_mode: document.getElementById('ve-elec-mode').value,
            meter_number: document.getElementById('ve-meter-no').value.trim(),
            last_meter_reading: Number(document.getElementById('ve-last-reading').value || 0),
            per_unit_rate: Number(document.getElementById('ve-rate').value),
            watchman_fee_mode: document.getElementById('ve-watch-mode').value,
            watchman_fee: Number(document.getElementById('ve-watch-fee').value),
            pest_control_charge: Number(document.getElementById('ve-pest').value),
            water_tanker_split_enabled: document.getElementById('ve-tanker').value === 'true',
            change_reason: document.getElementById('ve-reason').value
          })
        });
        state.dashboard = res.dashboard;
        toast(`Saved Terms v${res.version.version_num}`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const famForm = document.getElementById('add-family-form');
  if (famForm) {
    famForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api(`/api/owner/tenancies/${room.tenancy.id}/family`, {
          method: 'POST',
          body: JSON.stringify({
            full_name: document.getElementById('fam-name').value,
            relation: document.getElementById('fam-rel').value,
            phone: document.getElementById('fam-phone').value
          })
        });
        state.dashboard = res.dashboard;
        toast('Family contact saved', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  document.querySelectorAll('[data-verify-kyc]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api(`/api/owner/kyc/${btn.dataset.verifyKyc}/verify`, { method: 'POST' });
        state.dashboard = res.dashboard;
        toast('KYC verified', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  document.querySelectorAll('[data-reveal-kyc]').forEach((btn) => {
    btn.onclick = async () => {
      const mpin = prompt('Enter 6-digit Owner MPIN:');
      if (!mpin) return;
      try {
        const res = await api(`/api/owner/kyc/${btn.dataset.revealKyc}/reveal`, { method: 'POST', body: JSON.stringify({ mpin }) });
        state.revealedKyc[btn.dataset.revealKyc] = { number: res.doc_number_decrypted, signedUrl: res.signed_url };
        toast('KYC unlocked (60s)', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  document.querySelectorAll('[data-reset-tenancy-pin]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const res = await api('/api/owner/reset-member-pin', {
          method: 'POST',
          body: JSON.stringify({ target_type: 'tenancy', target_id: btn.dataset.resetTenancyPin })
        });
        state.dashboard = res.dashboard;
        toast(`New 4-digit Join Code: ${res.join_code}`, 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  document.querySelectorAll('[data-view-receipt]').forEach((btn) => {
    btn.onclick = () => {
      const rcpt = d.rent_receipts.find((r) => r.id === btn.dataset.viewReceipt) || (room.receipts || []).find((r) => r.id === btn.dataset.viewReceipt);
      if (rcpt) openReceiptModal(rcpt);
    };
  });
  document.querySelectorAll('[data-dl-receipt]').forEach((btn) => {
    btn.onclick = () => downloadReceiptPdf(btn.dataset.dlReceipt, btn.dataset.dlNum);
  });

  const moForm = document.getElementById('moveout-form');
  if (moForm) {
    const runMoveOut = async (confirm) => {
      try {
        const res = await api(`/api/owner/tenancies/${room.tenancy.id}/move-out`, {
          method: 'POST',
          body: JSON.stringify({
            move_out_date: document.getElementById('mo-date').value,
            final_units: Number(document.getElementById('mo-units').value),
            fixture_deductions: [{ item: 'Fixture & Paint', cost: Number(document.getElementById('mo-deduction').value || 0) }],
            waive_lock_in: document.getElementById('mo-waive').value === 'true',
            apply_penalty: document.getElementById('mo-waive').value !== 'true',
            confirm_settlement: confirm
          })
        });
        const s = res.settlement;
        document.getElementById('mo-result').innerHTML = `<div class="timeline-item">Deductions: <strong>${inr(s.total_deductions)}</strong> • Refund: <strong style="color:var(--emerald)">${inr(s.refundable_deposit)}</strong></div>`;
        if (confirm) {
          state.dashboard = res.dashboard;
          state.selectedRoomId = null;
          toast('Tenancy settled & flat marked Vacant', 'success');
          triggerRender();
        }
      } catch (err) { toast(err.message, 'error'); }
    };
    moForm.onsubmit = (e) => { e.preventDefault(); runMoveOut(false); };
    document.getElementById('mo-confirm').onclick = () => runMoveOut(true);
    document.getElementById('mo-notice').onclick = async () => {
      try {
        const res = await api(`/api/owner/tenancies/${room.tenancy.id}/notice`, { method: 'POST' });
        state.dashboard = res.dashboard;
        toast('Marked Notice Period', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }
}
