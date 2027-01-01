/**
 * NivasOS Resident App
 * ---------------------------------------------------------------------------
 * Symbol-first mobile/desktop resident view with:
 *   - Rent breakdown, UPI pay, WhatsApp Owner & PDF receipts
 *   - 7-item Given Facilities verification + camera photo upload
 *   - Interactive Google Map of current flat + "Relocate / Search Other Flats"
 *   - Complaints (with photo capture), Watchman rating, Family & KYC
 */
import { esc, ICONS, inr, shortDate, shortDateTime } from '../icons.js';
import {
  api,
  buildResidentWhatsappMsg,
  loadPublicFlats,
  readImageFileAsDataUrl,
  state,
  toast,
  triggerRender,
  whatsappUrl
} from './state.js';
import { downloadReceiptPdf, openReceiptModal } from './modals.js';
import { renderGoogleMapCard } from './maps.js';
import { bindDiscoveryEvents, renderDiscoveryPanel } from './discovery.js';

export function renderResidentApp(renderTopbar, bindTopbarEvents) {
  const d = state.dashboard;
  if (!d) {
    document.getElementById('app').innerHTML = `${renderTopbar()}<div class="main-container">Loading your home…</div>`;
    bindTopbarEvents();
    return;
  }
  if (!d.tenancy) {
    document.getElementById('app').innerHTML = `
      ${renderTopbar()}
      <main class="main-container">
        <div class="card"><h3>No Active Flat Linked</h3><p style="color:var(--text-muted)">Contact our Property Operator (+91 ${esc(d.operator_contact?.phone || '9000011000')}) to link your flat.</p></div>
      </main>
    `;
    bindTopbarEvents();
    return;
  }

  const bill = d.current_bill;
  const needsOnboarding = d.tenancy?.status === 'onboarding' || !d.handover_checklist;
  const facDefaults = d.handover_checklist?.facilities || d.tenancy?.owner_facilities || {};
  const facPending = !(d.handover_checklist?.facilities?.verified_at || d.handover_checklist?.resident_signature_present);

  document.getElementById('app').innerHTML = `
    ${renderTopbar()}
    <main class="main-container">
      <div class="mobile-shell">
        <div class="hero-rent-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
            <div>
              <div style="font-size:12px;opacity:.8">🏢 ${esc(d.building.name)} • 🏠 Flat ${esc(d.room.room_number)} (${esc(d.room.unit_type)})</div>
              <h1 style="margin:4px 0;font-size:28px" class="tabular">${bill.balance_due > 0 ? inr(bill.balance_due) : 'All Clear • Paid'}</h1>
              <div style="font-size:12.5px;opacity:.85">Cycle: ${d.tenancy.rent_cycle_day}th • Lock-In till ${shortDate(d.tenancy.lock_in_end_date)}</div>
            </div>
            ${bill.balance_due > 0 ? `
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn btn-emerald" id="res-pay-upi">${ICONS.zap} Pay ${inr(bill.balance_due)}</button>
                ${bill.upi_intent ? `<a class="btn btn-secondary" href="${esc(bill.upi_intent)}">UPI App</a>` : ''}
                <a class="btn btn-secondary" href="${esc(whatsappUrl(d.owner_contact_phone, buildResidentWhatsappMsg({ d, bill })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} Owner</a>
              </div>
            ` : `
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                <span class="badge badge-emerald" style="font-size:13px;padding:6px 12px">${ICONS.check} Paid (${esc(d.current_month)})</span>
                <a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl(d.owner_contact_phone, buildResidentWhatsappMsg({ d, bill })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} Owner</a>
              </div>
            `}
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:10px;margin-top:16px;padding-top:12px;border-top:1px solid rgba(255,255,255,0.16);font-size:12px">
            <div><span style="opacity:.75">🏠 Rent</span><br/><strong class="tabular">${inr(bill.base_rent)}</strong></div>
            <div><span style="opacity:.75">🛠️ Maint.</span><br/><strong class="tabular">${inr(bill.monthly_maintenance || 0)}</strong></div>
            <div><span style="opacity:.75">⚡ Elec</span><br/><strong class="tabular">${(bill.electricity_mode === 'not_included' || bill.electricity_mode === 'metered') ? inr(bill.electricity_charge) : 'Included'}</strong></div>
            <div><span style="opacity:.75">🛡️ Watchman</span><br/><strong class="tabular">${inr(bill.watchman_charge)}</strong></div>
            <div><span style="opacity:.75">💧 Tanker/Extra</span><br/><strong class="tabular">${inr(bill.water_tanker_share + bill.pest_control_charge + (bill.extra_charges_total || 0))}</strong></div>
          </div>
        </div>

        <div class="nav-tabs" style="margin-bottom:4px">
          <button class="nav-tab ${state.residentTab === 'home' ? 'active' : ''}" data-rtab="home">${ICONS.receipt} Rent (${d.receipts.length})</button>
          <button class="nav-tab ${state.residentTab === 'facilities' ? 'active' : ''}" data-rtab="facilities">${ICONS.check} Facilities ${facPending ? '•!' : ''}</button>
          <button class="nav-tab ${state.residentTab === 'discover' ? 'active' : ''}" data-rtab="discover">${ICONS.mapPin} Map &amp; Relocate</button>
          <button class="nav-tab ${state.residentTab === 'support' ? 'active' : ''}" data-rtab="support">${ICONS.wrench} Support</button>
          <button class="nav-tab ${state.residentTab === 'family' ? 'active' : ''}" data-rtab="family">${ICONS.lock} KYC</button>
        </div>

        ${state.residentTab === 'home' ? `
          <div style="display:grid;gap:16px">
            <div class="card">
              <div class="section-header"><h3 class="section-title">${ICONS.receipt} Payment Receipts</h3><span class="badge badge-neutral">${d.receipts.length}</span></div>
              <div class="timeline">
                ${d.receipts.map((r) => `
                  <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                    <div><strong>${esc(r.receipt_number)}</strong> • ${esc(r.billing_month)} • <strong class="tabular" style="color:var(--emerald)">${inr(r.total_paid)}</strong></div>
                    <div style="display:flex;gap:6px">
                      <button class="btn btn-secondary btn-sm" data-res-receipt="${esc(r.id)}">View</button>
                      <button class="btn btn-emerald btn-sm" data-res-dl="${esc(r.id)}" data-res-num="${esc(r.receipt_number)}">PDF</button>
                    </div>
                  </div>
                `).join('') || '<div style="font-size:12.5px;color:var(--text-muted)">No receipts yet.</div>'}
              </div>
            </div>

            ${d.previous_resident ? `
              <div class="card">
                <div class="section-header"><h3 class="section-title">1 Past Resident</h3><span class="badge badge-neutral">Previous</span></div>
                <div style="font-size:13px;color:var(--text-muted)">
                  <strong>${esc(d.previous_resident.resident_name)}</strong> (${esc(d.previous_resident.move_in_date)} → ${esc(d.previous_resident.move_out_date || 'Moved Out')})
                  ${d.previous_resident.last_meter_reading !== null ? ` • Meter: <strong>${d.previous_resident.last_meter_reading} kWh</strong>` : ''}
                  ${d.previous_resident.paint_condition ? ` • Paint: <strong>${esc(d.previous_resident.paint_condition)}</strong>` : ''}
                </div>
              </div>
            ` : ''}
          </div>
        ` : ''}

        ${state.residentTab === 'facilities' ? `
          <div class="card">
            <div class="section-header">
              <h3 class="section-title">${ICONS.check} Given Facilities by Owner</h3>
              <span class="badge ${facPending ? 'badge-amber' : 'badge-emerald'}">${facPending ? 'Inspect & Submit' : 'Verified'}</span>
            </div>
            <form id="res-facilities-form" style="display:grid;gap:10px">
              <div class="form-grid">
                <label class="timeline-item" style="display:flex;align-items:center;gap:8px;cursor:pointer"><input id="fac-color" type="checkbox" ${facDefaults.color_given_by_owner ? 'checked' : ''} style="width:auto" /><span>🎨 Color given</span></label>
                <label class="timeline-item" style="display:flex;align-items:center;gap:8px;cursor:pointer"><input id="fac-pest" type="checkbox" ${facDefaults.pest_control_done ? 'checked' : ''} style="width:auto" /><span>🧪 Pest control</span></label>
                <div class="timeline-item" style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                  <label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input id="fac-has-fans" type="checkbox" ${facDefaults.has_fans !== false ? 'checked' : ''} style="width:auto" /><span>🌀 Fans</span></label>
                  <input id="fac-fans-count" type="number" min="0" max="15" value="${facDefaults.fans_count ?? d.handover_checklist?.fans_count ?? 2}" style="width:68px" />
                </div>
                <div class="timeline-item" style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                  <label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input id="fac-has-lights" type="checkbox" ${facDefaults.has_lights !== false ? 'checked' : ''} style="width:auto" /><span>💡 Lights</span></label>
                  <input id="fac-lights-count" type="number" min="0" max="30" value="${facDefaults.lights_count ?? d.handover_checklist?.bulbs_count ?? 4}" style="width:68px" />
                </div>
                <label class="timeline-item" style="display:flex;align-items:center;gap:8px;cursor:pointer"><input id="fac-ro" type="checkbox" ${facDefaults.ro_filter ? 'checked' : ''} style="width:auto" /><span>💧 RO Filter</span></label>
                <label class="timeline-item" style="display:flex;align-items:center;gap:8px;cursor:pointer"><input id="fac-geyser" type="checkbox" ${facDefaults.geyser ? 'checked' : ''} style="width:auto" /><span>🔥 Geyser</span></label>
                <label class="timeline-item" style="display:flex;align-items:center;gap:8px;cursor:pointer"><input id="fac-switches" type="checkbox" ${facDefaults.all_switches_working !== false ? 'checked' : ''} style="width:auto" /><span>🔌 Switches OK</span></label>
                <div class="timeline-item">
                  <label style="font-size:12px;font-weight:600;display:flex;align-items:center;gap:6px">${ICONS.camera} Capture Photo (Media Vault)</label>
                  <input id="fac-photo" type="file" accept="image/*" capture="environment" style="margin-top:6px;padding:6px" />
                </div>
              </div>
              <input id="fac-notes" value="${esc(facDefaults.resident_notes || '')}" placeholder="Optional inspection note…" />
              <button class="btn btn-primary" type="submit">${ICONS.check} Submit Facilities to Owner</button>
            </form>
            ${d.handover_checklist?.photos?.length ? `
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
                ${d.handover_checklist.photos.map((p) => `<img src="${esc(p)}" style="width:110px;height:82px;object-fit:cover;border-radius:10px;border:1px solid var(--border)" />`).join('')}
              </div>
            ` : ''}
          </div>
        ` : ''}

        ${state.residentTab === 'discover' ? `
          <div style="display:grid;gap:16px">
            ${renderGoogleMapCard({
              title: `Your Flat Location • ${d.building.name} (#${d.room.room_number})`,
              address: d.building.address,
              latitude: d.building.latitude,
              longitude: d.building.longitude,
              nearby: d.building.nearby
            })}
            <div>
              <h3 style="margin:6px 0 12px">${ICONS.search} Looking to Relocate? Search Other Available Flats</h3>
              ${renderDiscoveryPanel({ embedded: true })}
            </div>
          </div>
        ` : ''}

        ${state.residentTab === 'support' ? `
          <div class="split-2">
            <div class="card">
              <div class="section-header"><h3 class="section-title">${ICONS.wrench} Raise Complaint</h3></div>
              <form id="res-ticket-form" style="display:grid;gap:10px">
                <select id="rt-cat">
                  <option value="electrical">⚡ Electrical</option>
                  <option value="water_supply">💧 Water Supply</option>
                  <option value="pest_control">🧪 Pest Control</option>
                  <option value="neighbor_dispute">🔊 Noise / Dispute</option>
                </select>
                <input id="rt-title" placeholder="Short summary" required />
                <textarea id="rt-desc" rows="2" placeholder="Details…"></textarea>
                <div class="field"><label>${ICONS.camera} Issue Photo (Optional)</label><input id="rt-photo" type="file" accept="image/*" capture="environment" /></div>
                <button class="btn btn-primary" type="submit">Submit Complaint</button>
              </form>
              <div class="timeline" style="margin-top:12px">
                ${d.tickets.map((t) => `<div class="timeline-item" style="display:flex;justify-content:space-between"><span><strong>${esc(t.title)}</strong></span><span class="badge badge-sky">${esc(t.status)}</span></div>`).join('')}
              </div>
            </div>

            <div class="card" style="align-self:start">
              <div class="section-header"><h3 class="section-title">${ICONS.star} Watchman Rating</h3></div>
              <form id="res-rating-form" style="display:grid;gap:10px">
                <div style="display:flex;gap:8px">${[1, 2, 3, 4, 5].map((s) => `<button type="button" class="btn btn-secondary btn-sm" data-star="${s}" style="font-size:16px;color:${(d.my_staff_rating?.stars || 5) >= s ? 'var(--amber)' : 'var(--text-soft)'}">★</button>`).join('')}</div>
                <input type="hidden" id="rr-stars" value="${d.my_staff_rating?.stars || 5}" />
                <input id="rr-comment" value="${esc(d.my_staff_rating?.comment || '')}" placeholder="Monthly feedback…" />
                <button class="btn btn-secondary" type="submit">Save Rating</button>
              </form>
            </div>
          </div>
        ` : ''}

        ${state.residentTab === 'family' ? `
          <div style="display:grid;gap:16px">
            ${needsOnboarding ? `
              <div class="card">
                <div class="section-header"><h3 class="section-title">${ICONS.lock} Complete KYC &amp; Handover</h3><span class="badge badge-amber">Action Required</span></div>
                <form id="res-onboard-form" style="display:grid;gap:12px">
                  <div class="form-grid">
                    <div class="field"><label>4-Digit Join Code</label><input id="ro-code" value="${esc(d.tenancy.invite_code_plain_hint)}" required /></div>
                    <div class="field"><label>KYC Type</label><select id="ro-kyc-type"><option value="aadhaar">Aadhaar</option><option value="pan">PAN</option></select></div>
                    <div class="field"><label>Document # (Encrypted)</label><input id="ro-kyc-num" value="5482 1100 9921" required /></div>
                    <div class="field"><label>Family Contact</label><input id="ro-fam" placeholder="Name • Mobile" /></div>
                  </div>
                  <label style="display:flex;align-items:center;gap:8px;font-size:12.5px"><input id="ro-consent" type="checkbox" checked style="width:auto" />Consent to encrypted KYC storage</label>
                  <canvas id="sig-canvas" class="sig-canvas" width="520" height="120"></canvas>
                  <div style="display:flex;gap:8px"><button type="button" class="btn btn-secondary btn-sm" id="sig-clear">Clear Sign</button><button class="btn btn-primary" type="submit">Submit KYC</button></div>
                </form>
              </div>
            ` : `<div class="card"><span class="badge badge-emerald">${ICONS.check} KYC Verified (${d.kyc_documents.map((k) => k.doc_number_masked).join(', ') || 'Saved'})</span></div>`}

            <div class="card">
              <div class="section-header"><h3 class="section-title">${ICONS.users} Family Contacts</h3></div>
              <div class="timeline" style="margin-bottom:10px">
                ${(d.family_members || []).map((f) => `<div class="timeline-item" style="display:flex;justify-content:space-between"><strong>${esc(f.full_name)} (${esc(f.relation)})</strong><span>${esc(f.phone_masked)}</span></div>`).join('')}
              </div>
              <form id="res-family-form" style="display:flex;gap:8px;flex-wrap:wrap">
                <input id="rf-name" placeholder="Name" style="flex:1" required />
                <input id="rf-rel" placeholder="Relation" style="width:95px" required />
                <input id="rf-phone" placeholder="Mobile" maxlength="10" style="width:115px" required />
                <button class="btn btn-secondary btn-sm" type="submit">Add</button>
              </form>
            </div>
          </div>
        ` : ''}
      </div>
    </main>
  `;

  bindTopbarEvents();
  document.querySelectorAll('[data-rtab]').forEach((btn) => {
    btn.onclick = async () => {
      state.residentTab = btn.dataset.rtab;
      if (state.residentTab === 'discover' && !state.publicListings) {
        await loadPublicFlats().catch(() => {});
      }
      triggerRender();
    };
  });
  if (state.residentTab === 'discover') {
    bindDiscoveryEvents();
    if (!state.publicListings) loadPublicFlats().then(triggerRender).catch(() => {});
  }

  const payBtn = document.getElementById('res-pay-upi');
  if (payBtn) {
    payBtn.onclick = async () => {
      try {
        const res = await api('/api/resident/pay', { method: 'POST', body: JSON.stringify({ billing_month: d.current_month }) });
        state.dashboard = res.dashboard;
        toast(`Paid! Receipt ${res.receipt.receipt_number} issued`, 'success');
        triggerRender();
        openReceiptModal(res.receipt);
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const canvas = document.getElementById('sig-canvas');
  let signed = false;
  if (canvas) {
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#1e1b4b';
    ctx.lineWidth = 2.5;
    let drawing = false;
    const pos = (ev) => {
      const r = canvas.getBoundingClientRect();
      const cx = ev.touches ? ev.touches[0].clientX : ev.clientX;
      const cy = ev.touches ? ev.touches[0].clientY : ev.clientY;
      return { x: (cx - r.left) * (canvas.width / r.width), y: (cy - r.top) * (canvas.height / r.height) };
    };
    canvas.onmousedown = (ev) => { drawing = true; signed = true; const p = pos(ev); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
    canvas.onmousemove = (ev) => { if (!drawing) return; const p = pos(ev); ctx.lineTo(p.x, p.y); ctx.stroke(); };
    window.onmouseup = () => { drawing = false; };
    document.getElementById('sig-clear').onclick = () => { ctx.clearRect(0, 0, canvas.width, canvas.height); signed = false; };
    document.getElementById('res-onboard-form').onsubmit = async (e) => {
      e.preventDefault();
      if (!document.getElementById('ro-consent').checked) return toast('Please accept KYC consent.', 'error');
      const famRaw = document.getElementById('ro-fam').value.trim();
      const family_members = famRaw ? [{ full_name: famRaw.split('•')[0].trim(), relation: 'Family', phone: famRaw.split('•')[1]?.trim() || '9900000000' }] : [];
      try {
        const res = await api('/api/resident/onboarding', {
          method: 'POST',
          body: JSON.stringify({
            join_code: document.getElementById('ro-code').value,
            kyc_type: document.getElementById('ro-kyc-type').value,
            kyc_number: document.getElementById('ro-kyc-num').value,
            kyc_consent: true,
            family_members,
            handover: { bulbs_count: 4, fans_count: 2, signature_data: signed ? canvas.toDataURL() : 'digital-verified' }
          })
        });
        state.dashboard = res.dashboard;
        toast('KYC & Handover saved!', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const facForm = document.getElementById('res-facilities-form');
  if (facForm) {
    facForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const photoFile = document.getElementById('fac-photo')?.files?.[0];
        const photoDataUrl = photoFile ? await readImageFileAsDataUrl(photoFile) : null;
        const res = await api('/api/resident/facilities-verify', {
          method: 'POST',
          body: JSON.stringify({
            photo_data_url: photoDataUrl,
            facilities: {
              color_given_by_owner: document.getElementById('fac-color').checked,
              pest_control_done: document.getElementById('fac-pest').checked,
              has_fans: document.getElementById('fac-has-fans').checked,
              fans_count: Number(document.getElementById('fac-fans-count').value || 0),
              has_lights: document.getElementById('fac-has-lights').checked,
              lights_count: Number(document.getElementById('fac-lights-count').value || 0),
              ro_filter: document.getElementById('fac-ro').checked,
              geyser: document.getElementById('fac-geyser').checked,
              all_switches_working: document.getElementById('fac-switches').checked,
              resident_notes: document.getElementById('fac-notes').value
            }
          })
        });
        state.dashboard = res.dashboard;
        toast('Facilities verified & submitted!', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const tktForm = document.getElementById('res-ticket-form');
  if (tktForm) {
    tktForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const photoFile = document.getElementById('rt-photo')?.files?.[0];
        const photoDataUrl = photoFile ? await readImageFileAsDataUrl(photoFile) : null;
        const res = await api('/api/resident/tickets', {
          method: 'POST',
          body: JSON.stringify({
            category: document.getElementById('rt-cat').value,
            title: document.getElementById('rt-title').value,
            description: document.getElementById('rt-desc').value,
            photo_data_url: photoDataUrl
          })
        });
        state.dashboard = res.dashboard;
        toast('Complaint submitted', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  document.querySelectorAll('[data-star]').forEach((b) => {
    b.onclick = () => {
      const val = Number(b.dataset.star);
      document.getElementById('rr-stars').value = val;
      document.querySelectorAll('[data-star]').forEach((x) => { x.style.color = Number(x.dataset.star) <= val ? 'var(--amber)' : 'var(--text-soft)'; });
    };
  });
  const rateForm = document.getElementById('res-rating-form');
  if (rateForm) {
    rateForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/resident/rate-staff', { method: 'POST', body: JSON.stringify({ stars: Number(document.getElementById('rr-stars').value), comment: document.getElementById('rr-comment').value }) });
        state.dashboard = res.dashboard;
        toast('Rating saved', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  const resFamForm = document.getElementById('res-family-form');
  if (resFamForm) {
    resFamForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/resident/family', { method: 'POST', body: JSON.stringify({ full_name: document.getElementById('rf-name').value, relation: document.getElementById('rf-rel').value, phone: document.getElementById('rf-phone').value }) });
        state.dashboard = res.dashboard;
        toast('Contact added', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  }

  document.querySelectorAll('[data-res-receipt]').forEach((b) => {
    b.onclick = () => { const rcpt = d.receipts.find((r) => r.id === b.dataset.resReceipt); if (rcpt) openReceiptModal(rcpt); };
  });
  document.querySelectorAll('[data-res-dl]').forEach((b) => {
    b.onclick = () => downloadReceiptPdf(b.dataset.resDl, b.dataset.resNum);
  });
}
