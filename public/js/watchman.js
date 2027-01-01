/**
 * NivasOS Watchman & Building Security Console
 * ---------------------------------------------------------------------------
 * Bilingual (English / हिंदी) field interface for gate checks, building
 * maintenance, water tanker arrivals, offline queueing, and AI Camera
 * Meter Reading Extraction (`📷 AI Scan Meter`).
 */
import { esc, ICONS, inr, shortDateTime } from '../icons.js';
import { api, readImageFileAsDataUrl, state, toast, triggerRender } from './state.js';

export function renderWatchmanApp(renderTopbar, bindTopbarEvents) {
  const d = state.dashboard;
  if (!d) {
    document.getElementById('app').innerHTML = `${renderTopbar()}<div class="main-container">Loading security console…</div>`;
    bindTopbarEvents();
    return;
  }

  const hi = state.watchmanLang === 'hi';
  const meteredRooms = (d.rooms || []).filter((r) => r.tenancy_id && (r.electricity_mode === 'not_included' || r.electricity_mode === 'metered'));
  const actions = [
    { type: 'gate_check', en: '🛡️ Gate Security', hi: '🛡️ गेट सुरक्षा', qr: 'QR-GATE-01', note: 'Main gate & CCTV verified' },
    { type: 'corridor_clean', en: '🧹 Floor Upkeep', hi: '🧹 गलियारा सफाई', qr: 'QR-CORR-FL1', note: 'Corridors sanitized' },
    { type: 'water_tank_clean', en: '🚰 Tank Cleaned', hi: '🚰 टंकी सफाई', qr: 'QR-TANK-ROOF', note: 'Overhead tank cleaned' },
    { type: 'water_filter_service', en: '💧 RO Service', hi: '💧 फ़िल्टर सर्विस', qr: 'QR-RO-PLANT', note: 'RO filter flushed' },
    { type: 'tanker_arrival', en: '🚚 Tanker Arrival (₹)', hi: '🚚 पानी टैंकर (₹)', qr: 'QR-SUMP-01', note: '6,000L tanker delivered', cost: 1800 }
  ];

  document.getElementById('app').innerHTML = `
    ${renderTopbar()}
    <main class="main-container">
      <div class="mobile-shell">
        <div class="card" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
          <div>
            <div style="font-size:12px;color:var(--text-muted)">🏢 ${esc(d.building.name)}</div>
            <h2 style="margin:3px 0 0">${hi ? 'नमस्ते, ' + esc(state.user?.display_name || 'Staff') : 'Welcome, ' + esc(state.user?.display_name || 'Staff')}</h2>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <span class="badge badge-amber">${ICONS.star} ${d.avg_stars}</span>
            <button class="btn btn-secondary btn-sm" id="lang-toggle">${hi ? 'English' : 'हिंदी'}</button>
            <button class="btn btn-sm ${state.offlineMode ? 'btn-rose' : 'btn-emerald'}" id="offline-toggle">
              ${state.offlineMode ? `${ICONS.wifiOff} Offline (${state.offlineQueue.length})` : 'Online'}
            </button>
          </div>
        </div>

        <div class="staff-action-grid">
          ${actions.map((a) => `
            <button class="staff-tile" data-staff-log="${esc(a.type)}" data-note="${esc(a.note)}" data-qr="${esc(a.qr)}" data-cost="${a.cost || 0}">
              <span class="badge badge-emerald">1-Tap</span>
              <strong style="font-size:15px">${hi ? a.hi : a.en}</strong>
              <span style="font-size:11px;color:var(--text-muted)">${esc(a.qr)}</span>
            </button>
          `).join('')}
        </div>

        <div class="split-2">
          <div class="card">
            <div class="section-header"><h3 class="section-title">${ICONS.zap} ${hi ? 'मीटर रीडिंग' : 'Meter Reading'}</h3></div>
            <div class="ai-scan-box" style="margin-bottom:10px">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <strong style="font-size:12px">${ICONS.sparkles} ${hi ? 'AI मीटर फोटो स्कैन' : 'AI Meter Photo Scan'}</strong>
                <label class="btn btn-primary btn-sm" style="cursor:pointer;margin:0">
                  ${ICONS.camera} ${hi ? 'फोटो लें' : 'Scan Photo'}
                  <input id="sm-ai-photo" type="file" accept="image/*" capture="environment" style="display:none" ${meteredRooms.length ? '' : 'disabled'} />
                </label>
              </div>
              <div id="sm-ai-status" style="font-size:11.5px;color:var(--text-muted)">${hi ? 'मीटर फोटो से नंबर अपने आप भरें' : 'Auto-extract kWh numbers from meter photo.'}</div>
            </div>
            <form id="staff-meter-form" style="display:grid;gap:10px">
              <select id="sm-room">
                ${meteredRooms.length
                  ? meteredRooms.map((r) => `<option value="${esc(r.id)}" data-prev="${r.last_units}">Flat ${esc(r.room_number)} (${esc(r.resident_name)}) • Prev: ${r.last_units}</option>`).join('')
                  : '<option value="">No metered flats</option>'}
              </select>
              <input id="sm-units" type="number" step="0.5" placeholder="kWh reading" required ${meteredRooms.length ? '' : 'disabled'} />
              <input type="hidden" id="sm-photo-key" value="" />
              <input type="hidden" id="sm-ai-flag" value="false" />
              <button class="btn btn-primary" type="submit" ${meteredRooms.length ? '' : 'disabled'}>${hi ? 'रीडिंग सेव करें' : 'Save Meter Reading'}</button>
            </form>
          </div>

          <div class="card">
            <div class="section-header"><h3 class="section-title">${hi ? 'लॉग' : 'Activity Log'}</h3></div>
            <div class="timeline" style="max-height:260px;overflow-y:auto">
              ${d.logs.map((l) => `
                <div class="timeline-item">
                  <div style="display:flex;justify-content:space-between;font-size:11.5px;color:var(--text-muted)">
                    <span class="badge badge-sky">${esc(l.log_type)}</span>
                    <span>${shortDateTime(l.captured_offline_at)}</span>
                  </div>
                  <div style="font-size:12.5px;margin-top:4px">${esc(l.notes)} ${l.tanker_cost ? `<strong>(${inr(l.tanker_cost)})</strong>` : ''}</div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </div>
    </main>
  `;

  bindTopbarEvents();
  document.getElementById('lang-toggle').onclick = () => { state.watchmanLang = state.watchmanLang === 'en' ? 'hi' : 'en'; triggerRender(); };
  document.getElementById('offline-toggle').onclick = async () => {
    state.offlineMode = !state.offlineMode;
    if (!state.offlineMode && state.offlineQueue.length > 0) {
      try {
        const res = await api('/api/watchman/log', { method: 'POST', body: JSON.stringify({ batch: state.offlineQueue }) });
        state.offlineQueue = [];
        localStorage.setItem('nivas_offline_logs', '[]');
        state.dashboard = res.dashboard;
        toast(`Synced ${res.synced_count} log(s)`, 'success');
      } catch (err) { toast(err.message, 'error'); }
    }
    triggerRender();
  };

  document.querySelectorAll('[data-staff-log]').forEach((btn) => {
    btn.onclick = async () => {
      let tankerCost = Number(btn.dataset.cost || 0);
      if (btn.dataset.staffLog === 'tanker_arrival') {
        const entered = prompt('Tanker Bill Amount (₹):', '1800');
        if (entered === null) return;
        tankerCost = Number(entered);
      }
      const entry = { log_type: btn.dataset.staffLog, notes: btn.dataset.note, qr_checkpoint_code: btn.dataset.qr, tanker_cost: tankerCost, captured_offline_at: new Date().toISOString() };
      if (state.offlineMode) {
        state.offlineQueue.push(entry);
        localStorage.setItem('nivas_offline_logs', JSON.stringify(state.offlineQueue));
        toast('Queued offline', 'info');
        triggerRender();
        return;
      }
      try {
        const res = await api('/api/watchman/log', { method: 'POST', body: JSON.stringify(entry) });
        state.dashboard = res.dashboard;
        toast('Activity logged', 'success');
        triggerRender();
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  const aiPhoto = document.getElementById('sm-ai-photo');
  if (aiPhoto) {
    aiPhoto.onchange = async () => {
      const file = aiPhoto.files?.[0];
      if (!file) return;
      const roomSel = document.getElementById('sm-room');
      const prevUnits = Number(roomSel?.selectedOptions?.[0]?.dataset.prev || 0);
      const statusEl = document.getElementById('sm-ai-status');
      statusEl.textContent = 'Scanning meter with AI…';
      try {
        const dataUrl = await readImageFileAsDataUrl(file);
        const mediaRes = await api('/api/media/upload', { method: 'POST', body: JSON.stringify({ category: 'staff_meter', data_url: dataUrl }) });
        const aiRes = await api('/api/ai/extract-meter', { method: 'POST', body: JSON.stringify({ image_data_url: dataUrl, previous_units: prevUnits, file_name: file.name }) });
        document.getElementById('sm-units').value = aiRes.extracted_units;
        document.getElementById('sm-photo-key').value = mediaRes.url;
        document.getElementById('sm-ai-flag').value = 'true';
        statusEl.innerHTML = `<span class="badge badge-emerald">AI Extracted: ${aiRes.extracted_units} kWh</span>`;
        toast(`AI extracted ${aiRes.extracted_units} kWh`, 'success');
      } catch (err) {
        statusEl.textContent = err.message;
        toast(err.message, 'error');
      }
    };
  }

  document.getElementById('staff-meter-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/watchman/meter-reading', {
        method: 'POST',
        body: JSON.stringify({
          room_id: document.getElementById('sm-room').value,
          current_units: Number(document.getElementById('sm-units').value),
          photo_key: document.getElementById('sm-photo-key').value || null,
          ai_extracted: document.getElementById('sm-ai-flag').value === 'true'
        })
      });
      state.dashboard = res.dashboard;
      toast('Meter reading saved', 'success');
      triggerRender();
    } catch (err) { toast(err.message, 'error'); }
  };
}
