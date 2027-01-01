/**
 * NivasOS Shared Modals (Receipt Viewer, Verifier, Set PIN, Command Palette)
 * ---------------------------------------------------------------------------
 */
import { esc, ICONS, inr, qrSvg, shortDateTime } from '../icons.js';
import { api, buildReceiptWhatsappMsg, state, toast, triggerRender, whatsappUrl } from './state.js';

export async function downloadReceiptPdf(receiptId, receiptNumber) {
  try {
    const res = await fetch(`/api/receipts/${encodeURIComponent(receiptId)}/pdf`, {
      headers: { Authorization: `Bearer ${state.token}` }
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'PDF download failed');
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${receiptNumber || 'receipt'}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast(`Downloaded ${receiptNumber || 'receipt'}.pdf`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

export function openPublicReceiptVerifier() {
  const modalRoot = document.getElementById('modal-root');
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="pv-backdrop">
      <div class="modal-card" style="width:min(540px,100%)" onclick="event.stopPropagation()">
        <div class="section-header">
          <h3 style="margin:0">${ICONS.shield} Verify Receipt Authenticity</h3>
          <button class="btn btn-secondary btn-sm" id="pv-close">${ICONS.x}</button>
        </div>
        <form id="pv-form" style="display:flex;gap:8px;margin-bottom:14px">
          <input id="pv-num" placeholder="e.g. NV-202611-102-101" value="NV-202611-102-101" required />
          <button class="btn btn-primary btn-sm" type="submit">Verify</button>
        </form>
        <div id="pv-result"></div>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('pv-backdrop').onclick = close;
  document.getElementById('pv-close').onclick = close;
  document.getElementById('pv-form').onsubmit = async (e) => {
    e.preventDefault();
    const num = document.getElementById('pv-num').value.trim();
    const out = document.getElementById('pv-result');
    try {
      const res = await api(`/api/public/verify-receipt/${encodeURIComponent(num)}`);
      out.innerHTML = `
        <div class="timeline-item" style="border-color:${res.integrity_valid ? 'var(--emerald)' : 'var(--rose)'}">
          <span class="badge ${res.integrity_valid ? 'badge-emerald' : 'badge-rose'}">
            ${res.integrity_valid ? 'AUTHENTIC • UNMODIFIED' : 'INTEGRITY TAMPER DETECTED'}
          </span>
          <div style="margin-top:8px;font-size:13px">
            <strong>${esc(res.receipt_number)}</strong> • ${esc(res.building_name)} Flat ${esc(res.room_number)}<br/>
            Amount: <strong class="tabular">${inr(res.total_paid)}</strong> (${esc(res.billing_month)})
          </div>
          <div style="margin-top:6px;font-size:11px;color:var(--text-muted);word-break:break-all">SHA-256: ${esc(res.payload_sha256)}</div>
        </div>
      `;
    } catch (err) {
      out.innerHTML = `<div class="timeline-item" style="border-color:var(--rose);color:var(--rose)">${esc(err.message)}</div>`;
    }
  };
}

export function openReceiptModal(rcpt) {
  const modalRoot = document.getElementById('modal-root');
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="rcpt-backdrop">
      <div class="modal-card" style="width:min(680px,100%)" onclick="event.stopPropagation()">
        <div class="section-header">
          <h3 style="margin:0">${ICONS.receipt} Dual PDF Receipt</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-secondary btn-sm" id="rcpt-verify">Verify</button>
            <button class="btn btn-emerald btn-sm" id="rcpt-download-pdf">Download PDF</button>
            <a class="btn btn-secondary btn-sm" href="${esc(whatsappUrl('', buildReceiptWhatsappMsg({ rcpt, businessName: state.dashboard?.owner?.business_name })))}" target="_blank" rel="noopener noreferrer">${ICONS.whatsapp} WhatsApp</a>
            <button class="btn btn-primary btn-sm" id="rcpt-print">Print</button>
            <button class="btn btn-secondary btn-sm" id="rcpt-close">${ICONS.x}</button>
          </div>
        </div>
        <div class="receipt-paper">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:14px">
            <div>
              <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:#4f46e5">NivasOS Verified Dual Receipt</div>
              <h2 style="margin:4px 0 2px">${esc(rcpt.building_name)}</h2>
              <div style="font-size:13px;color:#475569">No: <strong>${esc(rcpt.receipt_number)}</strong> • ${esc(rcpt.billing_month)}</div>
            </div>
            ${qrSvg(rcpt.payload_sha256)}
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:16px 0;font-size:13px">
            <div>Resident: <strong>${esc(rcpt.resident_name)}</strong><br/>Flat: <strong>${esc(rcpt.room_number)}</strong></div>
            <div style="text-align:right">Issued: <strong>${shortDateTime(rcpt.issued_at)}</strong><br/>Ref: <strong>${esc(rcpt.gateway_ref)}</strong></div>
          </div>
          <div style="background:#f8fafc;padding:14px;border-radius:10px;border:1px solid #e2e8f0;display:flex;justify-content:space-between;font-size:16px">
            <strong>Total Paid</strong>
            <strong class="tabular" style="color:#059669">${inr(rcpt.total_paid)}</strong>
          </div>
          <div style="margin-top:14px;font-size:11px;color:#475569;word-break:break-all">
            <strong>SHA-256:</strong> ${esc(rcpt.payload_sha256)}
          </div>
        </div>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('rcpt-backdrop').onclick = close;
  document.getElementById('rcpt-close').onclick = close;
  document.getElementById('rcpt-print').onclick = () => window.print();
  document.getElementById('rcpt-verify').onclick = async () => {
    try {
      const res = await api(`/api/receipts/${encodeURIComponent(rcpt.id)}/verify`);
      toast(res.integrity_valid ? `Valid receipt (${res.receipt_number})` : 'Tamper detected!', res.integrity_valid ? 'success' : 'error');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  document.getElementById('rcpt-download-pdf').onclick = () => downloadReceiptPdf(rcpt.id, rcpt.receipt_number);
}

export function openSetPinModal() {
  const modalRoot = document.getElementById('modal-root');
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="pin-backdrop">
      <div class="modal-card" style="width:min(420px,100%)" onclick="event.stopPropagation()">
        <div class="section-header">
          <h3 style="margin:0">${ICONS.lock} Set / Change Login PIN</h3>
          <button class="btn btn-secondary btn-sm" id="pin-close">${ICONS.x}</button>
        </div>
        <form id="set-personal-pin-form" style="display:grid;gap:12px">
          <div class="field">
            <label>New Password or PIN (min 4 chars)</label>
            <input id="personal-new-pin" type="password" minlength="4" placeholder="e.g. 258014" required />
          </div>
          <div style="display:flex;gap:8px;justify-content:flex-end">
            <button type="button" class="btn btn-secondary btn-sm" id="pin-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Save PIN</button>
          </div>
        </form>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('pin-backdrop').onclick = close;
  document.getElementById('pin-close').onclick = close;
  document.getElementById('pin-cancel').onclick = close;
  document.getElementById('set-personal-pin-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/auth/set-pin', {
        method: 'POST',
        body: JSON.stringify({ new_pin: document.getElementById('personal-new-pin').value })
      });
      toast('Login PIN updated!', 'success');
      close();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

export function openCommandPalette() {
  if (state.activeWorkspace?.role !== 'owner' || !state.dashboard) return;
  const modalRoot = document.getElementById('modal-root');
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="cmd-backdrop">
      <div class="modal-card" style="width:min(540px,100%)" onclick="event.stopPropagation()">
        <div style="display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--border);padding-bottom:10px;margin-bottom:12px">
          ${ICONS.search}
          <input id="cmd-input" placeholder="Jump to Flat # or Resident…" style="border:none;background:none;padding:4px" autofocus />
          <button class="btn btn-secondary btn-sm" id="cmd-close">${ICONS.x}</button>
        </div>
        <div id="cmd-results" class="timeline" style="max-height:320px;overflow-y:auto"></div>
      </div>
    </div>
  `;
  const close = () => { modalRoot.innerHTML = ''; };
  document.getElementById('cmd-backdrop').onclick = close;
  document.getElementById('cmd-close').onclick = close;

  const renderHits = (term) => {
    const q = term.trim().toLowerCase();
    const hits = state.dashboard.rooms.filter((r) =>
      !q || String(r.room_number).toLowerCase().includes(q) || String(r.tenancy?.head_name || '').toLowerCase().includes(q)
    );
    document.getElementById('cmd-results').innerHTML = hits.map((r) => `
      <button class="persona-btn" data-cmd-room="${esc(r.id)}">
        <span><strong>Flat ${esc(r.room_number)}</strong> • ${esc(r.tenancy?.head_name || 'Vacant')}</span>
        <span class="badge badge-neutral">${r.current_bill ? inr(r.current_bill.balance_due) : 'Vacant'}</span>
      </button>
    `).join('') || '<p style="color:var(--text-muted);font-size:13px">No matching flats.</p>';
    document.querySelectorAll('[data-cmd-room]').forEach((b) => {
      b.onclick = () => {
        state.ownerTab = 'overview';
        state.selectedRoomId = b.dataset.cmdRoom;
        close();
        triggerRender();
      };
    });
  };
  renderHits('');
  document.getElementById('cmd-input').oninput = (e) => renderHits(e.target.value);
}
