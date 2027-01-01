/**
 * NivasOS Operator Console
 * ---------------------------------------------------------------------------
 * Operator acts as the property middleman:
 *   1. Onboards Owners & creates Building/Flat data (photos, amenities, lat/long, nearby places)
 *   2. Receives & manages public customer inquiries (no direct Owner number exposed)
 *   3. Links finalized Residents to a Vacant Flat & Owner
 *
 * PRIVACY: Operator NEVER sees private rent amounts, bills, receipts, or KYC.
 */
import { esc, ICONS } from '../icons.js';
import {
  api,
  readImageFileAsDataUrl,
  state,
  toast,
  triggerRender,
  whatsappUrl
} from './state.js';
import { googleMapsPinUrl } from './maps.js';

export function renderOperatorApp(renderTopbar, bindTopbarEvents) {
  const d = state.dashboard;
  if (!d) {
    document.getElementById('app').innerHTML = `${renderTopbar()}<div class="main-container">Loading Operator Console…</div>`;
    bindTopbarEvents();
    return;
  }

  const totalBuildings = d.owners.reduce((s, o) => s + o.buildings.length, 0);
  const vacantFlats = d.owners.flatMap((o) =>
    o.rooms
      .filter((r) => r.status !== 'occupied')
      .map((r) => ({ ...r, owner_id: o.owner_id, business_name: o.business_name, bname: o.buildings.find((b) => b.id === r.building_id)?.name || '' }))
  );
  const openInquiries = d.inquiries.filter((q) => q.status === 'new' || q.status === 'contacted');

  document.getElementById('app').innerHTML = `
    ${renderTopbar()}
    <main class="main-container">
      <div class="setup-banner" style="padding:14px 18px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <span class="badge badge-emerald">${ICONS.shield} Financial Privacy Enforced</span>
          <span style="font-size:13px">Operator manages property listings, Google Map coordinates, inquiries &amp; resident linking. Owner-Resident rent, receipts &amp; KYC remain private.</span>
        </div>
        <span class="badge badge-sky">📞 Public Contact: +91 ${esc(d.operator_contact?.phone || '9000011000')}</span>
      </div>

      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label"><span>Owners Linked</span>${ICONS.users}</div>
          <div class="kpi-value tabular">${d.owners.length}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Buildings</span>${ICONS.building}</div>
          <div class="kpi-value tabular">${totalBuildings}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Available Flats</span>${ICONS.home}</div>
          <div class="kpi-value tabular" style="color:var(--emerald)">${vacantFlats.length}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Open Inquiries</span>${ICONS.phone}</div>
          <div class="kpi-value tabular" style="color:var(--amber)">${openInquiries.length}</div>
        </div>
      </div>

      <div class="nav-tabs">
        <button class="nav-tab ${state.operatorTab === 'properties' ? 'active' : ''}" data-optab="properties">${ICONS.building} Owners, Photos &amp; Map Setup</button>
        <button class="nav-tab ${state.operatorTab === 'inquiries' ? 'active' : ''}" data-optab="inquiries">${ICONS.phone} Customer Inquiries (${d.inquiries.length})</button>
        <button class="nav-tab ${state.operatorTab === 'link' ? 'active' : ''}" data-optab="link">${ICONS.key} Link Resident to Flat</button>
      </div>

      ${state.operatorTab === 'properties' ? `
        <div class="split-2">
          <div style="display:grid;gap:16px;align-content:start">
            <div class="card">
              <div class="section-header"><h3 class="section-title">${ICONS.users} 1. Onboard New Property Owner</h3></div>
              <form id="op-onboard-owner-form" style="display:grid;gap:10px">
                <div class="form-grid">
                  <div class="field"><label>Owner Name</label><input id="oo-name" placeholder="e.g. Suresh Gupta" required /></div>
                  <div class="field"><label>Property Group Name</label><input id="oo-biz" placeholder="e.g. Lotus Homes" required /></div>
                  <div class="field"><label>Owner Mobile</label><input id="oo-phone" type="tel" maxlength="10" placeholder="98XXXXXXXX" required /></div>
                  <div class="field"><label>Login PIN (6 digits)</label><input id="oo-pin" maxlength="6" value="258014" required /></div>
                </div>
                <button class="btn btn-primary btn-sm" type="submit">${ICONS.plus} Create Isolated Owner DB</button>
              </form>
            </div>

            <div class="card">
              <div class="section-header"><h3 class="section-title">${ICONS.mapPin} 2. Add Building + Google Map + Nearby Places</h3></div>
              <form id="op-add-bld-form" style="display:grid;gap:10px">
                <div class="form-grid">
                  <div class="field">
                    <label>Select Owner</label>
                    <select id="obld-owner">
                      ${d.owners.map((o) => `<option value="${esc(o.owner_id)}">${esc(o.business_name)} (${esc(o.owner_name)})</option>`).join('')}
                    </select>
                  </div>
                  <div class="field"><label>Building Name</label><input id="obld-name" placeholder="e.g. Sunrise Heights" required /></div>
                  <div class="field" style="grid-column:span 2"><label>Address</label><input id="obld-addr" placeholder="Street, Area, City" required /></div>
                  <div class="field"><label>Floors</label><input id="obld-floors" type="number" min="1" max="20" value="3" /></div>
                  <div class="field"><label>Flats / Floor</label><input id="obld-fpf" type="number" min="1" max="10" value="2" /></div>
                  <div class="field"><label>Latitude</label><input id="obld-lat" type="number" step="0.0001" value="12.9716" required /></div>
                  <div class="field"><label>Longitude</label><input id="obld-lng" type="number" step="0.0001" value="77.5946" required /></div>
                </div>
                <div class="field">
                  <label>Amenities</label>
                  <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12.5px">
                    ${['RO Filter', 'Geyser', 'Watchman Security', '2-Wheeler Parking', 'Power Backup', 'Lift'].map((a) => `
                      <label style="display:flex;align-items:center;gap:4px"><input class="obld-am" type="checkbox" value="${a}" checked style="width:auto" />${a}</label>
                    `).join('')}
                  </div>
                </div>
                <div class="form-grid">
                  <div class="field"><label>🛣️ Main Road (km)</label><input id="obld-d-road" type="number" step="0.1" value="0.2" /></div>
                  <div class="field"><label>🏥 Hospital (km)</label><input id="obld-d-hosp" type="number" step="0.1" value="1.2" /></div>
                  <div class="field"><label>🏫 School (km)</label><input id="obld-d-sch" type="number" step="0.1" value="0.7" /></div>
                  <div class="field"><label>🛍️ Mall (km)</label><input id="obld-d-mall" type="number" step="0.1" value="2.0" /></div>
                  <div class="field"><label>🌳 Garden (km)</label><input id="obld-d-gar" type="number" step="0.1" value="0.4" /></div>
                  <div class="field"><label>🏛️ Function Hall (km)</label><input id="obld-d-hall" type="number" step="0.1" value="1.1" /></div>
                  <div class="field"><label>🚆 Railway (km)</label><input id="obld-d-rail" type="number" step="0.1" value="4.5" /></div>
                  <div class="field"><label>✈️ Airport (km)</label><input id="obld-d-air" type="number" step="0.5" value="35.0" /></div>
                </div>
                <div class="field">
                  <label>${ICONS.camera} Building Photo (Saved to Media Vault)</label>
                  <input id="obld-photo" type="file" accept="image/*" />
                </div>
                <button class="btn btn-primary" type="submit">${ICONS.plus} Save Building &amp; List Vacant Flats</button>
              </form>
            </div>
          </div>

          <div class="card" style="align-self:start">
            <div class="section-header"><h3 class="section-title">${ICONS.camera} Owner Properties &amp; Flat Photos</h3></div>
            <div class="timeline">
              ${d.owners.map((o) => `
                <div class="timeline-item" style="background:var(--bg-card)">
                  <div style="display:flex;justify-content:space-between;align-items:center">
                    <strong>${esc(o.business_name)}</strong>
                    <span class="badge badge-neutral">${esc(o.owner_name)} • ${o.rooms.length} flats</span>
                  </div>
                  <div style="display:grid;gap:6px;margin-top:8px">
                    ${o.buildings.map((b) => `
                      <div style="font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:6px;padding:6px 8px;background:var(--bg-subtle);border-radius:8px">
                        <span>🏢 <strong>${esc(b.name)}</strong> (${esc(b.address)})</span>
                        <a class="btn btn-secondary btn-sm" href="${esc(googleMapsPinUrl(b.latitude, b.longitude))}" target="_blank" rel="noopener noreferrer">${ICONS.mapPin} Map</a>
                      </div>
                    `).join('') || '<span style="font-size:12px;color:var(--text-muted)">No buildings yet</span>'}
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                    ${o.rooms.slice(0, 8).map((r) => `
                      <button type="button" class="btn btn-secondary btn-sm" data-op-photo-room="${esc(r.id)}" data-op-photo-owner="${esc(o.owner_id)}" title="Upload Flat Photo">
                        ${ICONS.camera} #${esc(r.room_number)} (${r.photos?.length || 0})
                      </button>
                    `).join('')}
                  </div>
                </div>
              `).join('')}
            </div>
            <input id="op-hidden-photo-input" type="file" accept="image/*" style="display:none" />
          </div>
        </div>
      ` : ''}

      ${state.operatorTab === 'inquiries' ? `
        <div class="card">
          <div class="section-header">
            <h3 class="section-title">${ICONS.phone} Customer Inquiries (Middleman Desk)</h3>
            <span class="badge badge-amber">${openInquiries.length} Active</span>
          </div>
          <div class="timeline">
            ${d.inquiries.map((q) => `
              <div class="timeline-item" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
                <div>
                  <strong>${esc(q.customer_name)}</strong> (${esc(q.customer_phone_masked)})
                  <span class="badge ${q.status === 'linked' ? 'badge-emerald' : q.status === 'new' ? 'badge-amber' : 'badge-sky'}" style="margin-left:6px">${esc(q.status.toUpperCase())}</span>
                  <div style="font-size:12.5px;margin-top:4px">
                    Interested in <strong>${esc(q.building_name)} • Flat ${esc(q.room_number)}</strong> (${esc(q.owner_business_name)})
                  </div>
                  <div style="font-size:12px;color:var(--text-muted)">"${esc(q.message)}" • Move-in: ${esc(q.preferred_move_in || 'Flexible')}</div>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                  ${q.customer_phone ? `<a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl(q.customer_phone, `Hello ${q.customer_name}, regarding your NivasOS enquiry for ${q.building_name} Flat ${q.room_number}.`))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} Call/WhatsApp</a>` : ''}
                  ${q.status !== 'linked' ? `<button class="btn btn-primary btn-sm" data-inq-link="${esc(q.id)}" data-inq-owner="${esc(q.owner_id)}" data-inq-room="${esc(q.room_id)}" data-inq-name="${esc(q.customer_name)}" data-inq-phone="${esc(q.customer_phone || '')}">${ICONS.key} Link to Flat</button>` : ''}
                </div>
              </div>
            `).join('') || '<p style="color:var(--text-muted);font-size:13px">No inquiries received yet.</p>'}
          </div>
        </div>
      ` : ''}

      ${state.operatorTab === 'link' ? `
        <div class="card" style="max-width:620px">
          <div class="section-header"><h3 class="section-title">${ICONS.key} Link Finalized Resident to Flat &amp; Owner</h3></div>
          <p style="font-size:13px;color:var(--text-muted);margin:0 0 14px">
            Once finalized with the Owner, enter the Resident's mobile number below. When they log in with their mobile number, their flat details will display automatically.
          </p>
          <form id="op-link-res-form" style="display:grid;gap:12px">
            <div class="field">
              <label>Select Available Flat (Owner + Building)</label>
              <select id="ol-flat" required>
                ${vacantFlats.length
                  ? vacantFlats.map((r) => `<option value="${esc(r.owner_id)}::${esc(r.id)}">${esc(r.business_name)} • ${esc(r.bname)} Flat #${esc(r.room_number)} (${esc(r.unit_type)})</option>`).join('')
                  : '<option value="">No vacant flats available</option>'}
              </select>
            </div>
            <div class="form-grid">
              <div class="field"><label>Resident Name</label><input id="ol-name" placeholder="Full Name" required /></div>
              <div class="field"><label>Resident Mobile (10 digits)</label><input id="ol-phone" type="tel" maxlength="10" placeholder="98XXXXXXXX" required /></div>
            </div>
            <div class="field"><label>Move-In Date</label><input id="ol-date" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></div>
            <button class="btn btn-primary" type="submit" ${vacantFlats.length ? '' : 'disabled'}>${ICONS.key} Link Resident &amp; Generate Join Code</button>
          </form>
        </div>
      ` : ''}
    </main>
  `;

  bindTopbarEvents();

  document.querySelectorAll('[data-optab]').forEach((btn) => {
    btn.onclick = () => {
      state.operatorTab = btn.dataset.optab;
      triggerRender();
    };
  });

  const ooForm = document.getElementById('op-onboard-owner-form');
  if (ooForm) {
    ooForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/operator/onboard-owner', {
          method: 'POST',
          body: JSON.stringify({
            display_name: document.getElementById('oo-name').value.trim(),
            business_name: document.getElementById('oo-biz').value.trim(),
            phone: document.getElementById('oo-phone').value.trim(),
            pin: document.getElementById('oo-pin').value.trim()
          })
        });
        state.dashboard = res.dashboard;
        toast(`Owner DB created! Owner PIN: ${res.owner_pin_hint}`, 'success');
        triggerRender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  const obldForm = document.getElementById('op-add-bld-form');
  if (obldForm) {
    obldForm.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const photoFile = document.getElementById('obld-photo')?.files?.[0];
        const photoDataUrl = photoFile ? await readImageFileAsDataUrl(photoFile) : null;
        const amenities = [...document.querySelectorAll('.obld-am:checked')].map((c) => c.value);
        const res = await api('/api/operator/buildings', {
          method: 'POST',
          body: JSON.stringify({
            owner_id: document.getElementById('obld-owner').value,
            name: document.getElementById('obld-name').value.trim(),
            address: document.getElementById('obld-addr').value.trim(),
            total_floors: Number(document.getElementById('obld-floors').value),
            flats_per_floor: Number(document.getElementById('obld-fpf').value),
            latitude: Number(document.getElementById('obld-lat').value),
            longitude: Number(document.getElementById('obld-lng').value),
            amenities,
            photo_data_url: photoDataUrl,
            nearby: {
              main_road: { name: 'Main Road', distance_km: Number(document.getElementById('obld-d-road').value || 0.2) },
              hospital: { name: 'Nearby Hospital', distance_km: Number(document.getElementById('obld-d-hosp').value || 1.2) },
              school: { name: 'Nearby School', distance_km: Number(document.getElementById('obld-d-sch').value || 0.7) },
              mall: { name: 'Shopping Mall', distance_km: Number(document.getElementById('obld-d-mall').value || 2.0) },
              garden: { name: 'Garden Park', distance_km: Number(document.getElementById('obld-d-gar').value || 0.4) },
              function_hall: { name: 'Function Hall', distance_km: Number(document.getElementById('obld-d-hall').value || 1.1) },
              railway: { name: 'Railway Station', distance_km: Number(document.getElementById('obld-d-rail').value || 4.5) },
              airport: { name: 'Airport', distance_km: Number(document.getElementById('obld-d-air').value || 35.0) }
            }
          })
        });
        state.dashboard = res.dashboard;
        toast('Building & Map Coordinates added to public search!', 'success');
        triggerRender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  // Flat photo uploader button handler
  const hiddenPhoto = document.getElementById('op-hidden-photo-input');
  let pendingPhotoTarget = null;
  document.querySelectorAll('[data-op-photo-room]').forEach((btn) => {
    btn.onclick = () => {
      pendingPhotoTarget = { roomId: btn.dataset.opPhotoRoom, ownerId: btn.dataset.opPhotoOwner };
      hiddenPhoto.click();
    };
  });
  if (hiddenPhoto) {
    hiddenPhoto.onchange = async () => {
      if (!hiddenPhoto.files?.[0] || !pendingPhotoTarget) return;
      try {
        const dataUrl = await readImageFileAsDataUrl(hiddenPhoto.files[0]);
        const res = await api(`/api/operator/rooms/${encodeURIComponent(pendingPhotoTarget.roomId)}/update`, {
          method: 'POST',
          body: JSON.stringify({ owner_id: pendingPhotoTarget.ownerId, photo_data_url: dataUrl })
        });
        state.dashboard = res.dashboard;
        toast('Flat photo saved to media vault!', 'success');
        triggerRender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }

  // Link directly from Customer Inquiry row
  document.querySelectorAll('[data-inq-link]').forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.inqName;
      const phone = btn.dataset.inqPhone || prompt(`Enter Resident 10-digit mobile for ${name}:`);
      if (!phone) return;
      try {
        const res = await api('/api/operator/link-resident', {
          method: 'POST',
          body: JSON.stringify({
            owner_id: btn.dataset.inqOwner,
            room_id: btn.dataset.inqRoom,
            resident_name: name,
            resident_phone: phone,
            inquiry_id: btn.dataset.inqLink
          })
        });
        state.dashboard = res.dashboard;
        toast(`Resident linked! 4-digit Join Code: ${res.join_code}`, 'success');
        triggerRender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  const linkForm = document.getElementById('op-link-res-form');
  if (linkForm) {
    linkForm.onsubmit = async (e) => {
      e.preventDefault();
      const [ownerId, roomId] = document.getElementById('ol-flat').value.split('::');
      try {
        const res = await api('/api/operator/link-resident', {
          method: 'POST',
          body: JSON.stringify({
            owner_id: ownerId,
            room_id: roomId,
            resident_name: document.getElementById('ol-name').value.trim(),
            resident_phone: document.getElementById('ol-phone').value.trim(),
            move_in_date: document.getElementById('ol-date').value
          })
        });
        state.dashboard = res.dashboard;
        toast(`Resident linked! 4-digit Join Code: ${res.join_code}`, 'success');
        triggerRender();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
}
