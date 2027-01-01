/**
 * NivasOS Public Flat Discovery, Amenity Search & Google Maps Browser
 * ---------------------------------------------------------------------------
 * Allows customers (before login) AND existing Residents (wanting to relocate)
 * to search available flats using:
 *   - Building & Flat photos
 *   - Amenity filters (RO Filter, Geyser, Watchman, Parking, BHK)
 *   - Nearby facility distances (Main Road, Hospital, School, Mall, Airport, Train)
 *   - Interactive Google Maps preview & directions
 *   - Direct Contact Operator inquiry (Owner's personal mobile stays hidden!)
 */
import { esc, ICONS } from '../icons.js';
import { api, loadPublicFlats, state, toast, triggerRender, whatsappUrl } from './state.js';
import { renderGoogleMapCard } from './maps.js';

const AMENITY_FILTER_OPTIONS = [
  ['', 'All Amenities'],
  ['RO Filter', '💧 RO Filter'],
  ['Geyser', '🔥 Geyser'],
  ['Watchman', '🛡️ Watchman'],
  ['Parking', '🛵 Parking'],
  ['Power Backup', '⚡ Power Backup']
];

function renderInquiryModal(listing) {
  const modalRoot = document.getElementById('modal-root');
  const op = listing.operator_contact || {};
  const waMsg = `Hi ${op.name || 'Operator'}, I am interested in ${listing.building_name} • Flat ${listing.room_number} (${listing.unit_type}). Please share visit availability.`;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="inq-backdrop">
      <div class="modal-card" style="width:min(520px,100%)" onclick="event.stopPropagation()">
        <div class="section-header">
          <h3 style="margin:0">${ICONS.phone} Contact Property Operator</h3>
          <button class="btn btn-secondary btn-sm" id="inq-close">${ICONS.x}</button>
        </div>

        <div class="timeline-item" style="margin-bottom:14px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <div>
              <strong>${esc(listing.building_name)} • Flat ${esc(listing.room_number)} (${esc(listing.unit_type)})</strong>
              <div style="font-size:12px;color:var(--text-muted);margin-top:2px">
                Operator: <strong>${esc(op.name || 'NivasOS Operator')}</strong> • 📞 <strong>+91 ${esc(op.phone || '9000011000')}</strong>
              </div>
            </div>
            <a class="btn btn-emerald btn-sm" href="${esc(whatsappUrl(op.phone, waMsg))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} WhatsApp Operator</a>
          </div>
          <div style="font-size:11.5px;color:var(--text-soft);margin-top:6px">
            ${ICONS.shield} Our Operator coordinates directly with the Owner and links your mobile number once finalized.
          </div>
        </div>

        <form id="public-inq-form" style="display:grid;gap:10px">
          <div class="form-grid">
            <div class="field"><label>Your Name</label><input id="pi-name" placeholder="Full Name" value="${esc(state.user?.display_name || '')}" required /></div>
            <div class="field"><label>Mobile Number (10 digits)</label><input id="pi-phone" type="tel" maxlength="10" placeholder="98XXXXXXXX" required /></div>
          </div>
          <div class="field"><label>Preferred Move-In Date</label><input id="pi-date" type="date" value="${new Date().toISOString().slice(0, 10)}" /></div>
          <div class="field"><label>Message / Visit Timing</label><textarea id="pi-msg" rows="2" placeholder="Interested in visiting this flat…"></textarea></div>
          <button class="btn btn-primary" type="submit">Send Request to Operator</button>
        </form>
      </div>
    </div>
  `;

  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('inq-backdrop').onclick = close;
  document.getElementById('inq-close').onclick = close;

  document.getElementById('public-inq-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/public/inquiries', {
        method: 'POST',
        body: JSON.stringify({
          owner_id: listing.owner_id,
          room_id: listing.room_id,
          customer_name: document.getElementById('pi-name').value.trim(),
          customer_phone: document.getElementById('pi-phone').value.trim(),
          preferred_move_in: document.getElementById('pi-date').value,
          message: document.getElementById('pi-msg').value.trim()
        })
      });
      close();
      toast(res.message || 'Enquiry sent to Operator!', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

/** Renders the complete Flat Search + Filter + Interactive Google Map view. */
export function renderDiscoveryPanel({ embedded = false } = {}) {
  const data = state.publicListings;
  const listings = data?.listings || [];
  const f = state.discoveryFilter;
  const selected = listings.find((l) => l.room_id === state.selectedListingRoomId) || listings[0] || null;
  const op = data?.operator_contact || {};

  return `
    <div style="display:grid;gap:16px">
      <div class="card">
        <div class="section-header" style="margin-bottom:12px">
          <div>
            <h3 class="section-title" style="display:flex;align-items:center;gap:8px">${ICONS.search} Find Available Flats &amp; Nearby Area</h3>
            <div style="font-size:12px;color:var(--text-muted)">
              ${ICONS.phone} Operator Helpdesk: <strong>+91 ${esc(op.phone || '9000011000')}</strong> • ${listings.length} flat(s) available
            </div>
          </div>
          ${!embedded ? `<button class="btn btn-secondary btn-sm" id="disc-back-login">${ICONS.key} Sign In</button>` : ''}
        </div>

        <form id="disc-filter-form" style="display:grid;grid-template-columns:2fr 1fr 1fr 1fr auto;gap:8px;align-items:end">
          <div class="field">
            <label>Area / Building / Flat</label>
            <input id="df-q" value="${esc(f.q)}" placeholder="e.g. Indiranagar, HSR, 1BHK…" />
          </div>
          <div class="field">
            <label>Flat Type</label>
            <select id="df-bhk">
              ${['all', '1BHK', '2BHK', '3BHK'].map((u) => `<option value="${u}" ${f.unit_type === u ? 'selected' : ''}>${u === 'all' ? 'All BHK' : u}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Amenity</label>
            <select id="df-amenity">
              ${AMENITY_FILTER_OPTIONS.map(([val, lbl]) => `<option value="${esc(val)}" ${f.amenity === val ? 'selected' : ''}>${lbl}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>Main Road</label>
            <select id="df-road">
              <option value="" ${!f.max_road_km ? 'selected' : ''}>Any Distance</option>
              <option value="0.25" ${f.max_road_km === '0.25' ? 'selected' : ''}>Under 250 m</option>
              <option value="0.5" ${f.max_road_km === '0.5' ? 'selected' : ''}>Under 500 m</option>
            </select>
          </div>
          <button class="btn btn-primary" type="submit">${ICONS.search} Search</button>
        </form>
      </div>

      ${!data ? `
        <div class="empty-state">Loading available flats…</div>
      ` : listings.length === 0 ? `
        <div class="empty-state">
          <div style="font-size:28px;margin-bottom:6px">🏠</div>
          No flats matched your filters. Try clearing filters or search another area.
        </div>
      ` : `
        <div class="split-2" style="align-items:start">
          <div class="listing-grid">
            ${listings.map((item) => {
              const photo = item.photos?.[0] || '';
              const isSel = selected?.room_id === item.room_id;
              return `
                <div class="listing-card ${isSel ? 'selected' : ''}" data-select-listing="${esc(item.room_id)}" style="cursor:pointer">
                  ${photo ? `<img class="listing-photo" src="${esc(photo)}" alt="${esc(item.building_name)} Flat ${esc(item.room_number)}" />` : ''}
                  <div class="listing-body">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                      <div>
                        <strong style="font-size:15px">${esc(item.building_name)} • #${esc(item.room_number)}</strong>
                        <div style="font-size:12px;color:var(--text-muted)">${esc(item.address)}</div>
                      </div>
                      <span class="badge ${item.status === 'vacant' ? 'badge-emerald' : 'badge-amber'}">
                        ${esc(item.unit_type)} • Fl ${item.floor_number}
                      </span>
                    </div>

                    <div class="amenity-chips">
                      ${(item.amenities || []).slice(0, 5).map((a) => `<span class="chip">${ICONS.check} ${esc(a)}</span>`).join('')}
                    </div>

                    <div style="font-size:11.5px;color:var(--text-muted);display:flex;gap:10px;flex-wrap:wrap">
                      ${item.nearby?.main_road ? `<span>🛣️ ${item.nearby.main_road.distance_km}km Road</span>` : ''}
                      ${item.nearby?.hospital ? `<span>🏥 ${item.nearby.hospital.distance_km}km Hosp</span>` : ''}
                      ${item.nearby?.school ? `<span>🏫 ${item.nearby.school.distance_km}km School</span>` : ''}
                      ${item.nearby?.mall ? `<span>🛍️ ${item.nearby.mall.distance_km}km Mall</span>` : ''}
                    </div>

                    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:6px">
                      <button type="button" class="btn btn-primary btn-sm" data-inq-room="${esc(item.room_id)}">${ICONS.phone} Contact Operator</button>
                      <button type="button" class="btn btn-secondary btn-sm" data-map-room="${esc(item.room_id)}">${ICONS.mapPin} Google Map</button>
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>

          <div style="position:sticky;top:76px">
            ${selected ? renderGoogleMapCard({
              title: `${selected.building_name} • Flat ${selected.room_number} (${selected.unit_type})`,
              address: selected.address,
              latitude: selected.latitude,
              longitude: selected.longitude,
              nearby: selected.nearby
            }) : ''}
          </div>
        </div>
      `}
    </div>
  `;
}

export function bindDiscoveryEvents() {
  const backBtn = document.getElementById('disc-back-login');
  if (backBtn) {
    backBtn.onclick = () => {
      state.authView = 'login';
      triggerRender();
    };
  }

  const form = document.getElementById('disc-filter-form');
  if (form) {
    form.onsubmit = async (e) => {
      e.preventDefault();
      state.discoveryFilter = {
        q: document.getElementById('df-q').value.trim(),
        unit_type: document.getElementById('df-bhk').value,
        amenity: document.getElementById('df-amenity').value,
        max_road_km: document.getElementById('df-road').value
      };
      await loadPublicFlats();
      triggerRender();
    };
  }

  document.querySelectorAll('[data-select-listing], [data-map-room]').forEach((el) => {
    el.onclick = () => {
      state.selectedListingRoomId = el.dataset.selectListing || el.dataset.mapRoom;
      triggerRender();
    };
  });

  document.querySelectorAll('[data-inq-room]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const listing = state.publicListings?.listings?.find((l) => l.room_id === btn.dataset.inqRoom);
      if (listing) renderInquiryModal(listing);
    };
  });
}
