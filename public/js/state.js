/**
 * NivasOS Shared Frontend State, API Fetcher & WhatsApp Helpers
 * ---------------------------------------------------------------------------
 * Keeps token/session storage, toast notifications, image-to-base64 camera
 * reading, and zero-cost `wa.me` link builders in one simple file.
 */
import { esc, inr } from '../icons.js';

export const state = {
  token: localStorage.getItem('nivas_token') || null,
  user: JSON.parse(localStorage.getItem('nivas_user') || 'null'),
  activeWorkspace: JSON.parse(localStorage.getItem('nivas_workspace') || 'null'),
  workspaces: JSON.parse(localStorage.getItem('nivas_workspaces') || '[]'),
  requiresMpin: false,
  theme: localStorage.getItem('nivas_theme') || 'light',
  authView: 'login', // login | discover | signup | otp
  authStep: 'phone',
  authRole: 'owner', // owner | resident | watchman | operator
  authPhone: '',
  authSecret: '',
  authChannel: 'whatsapp',
  authName: '',
  authBusiness: '',
  otpHint: '',
  // Public discovery & map state
  publicListings: null,
  discoveryFilter: { q: '', unit_type: 'all', amenity: '', max_road_km: '' },
  selectedListingRoomId: null,
  // Role dashboard tabs
  operatorTab: 'properties', // properties | inquiries | link
  ownerTab: 'overview', // overview | extra | facilities | watchman | tickets | security
  residentTab: 'home', // home | facilities | discover | support | family
  roomSearch: '',
  roomStatusFilter: 'all',
  selectedBuildingId: 'all',
  selectedRoomId: null,
  drawerTab: 'bill', // bill | versioning | kyc | moveout
  dashboard: null,
  watchmanLang: 'en',
  offlineMode: false,
  offlineQueue: JSON.parse(localStorage.getItem('nivas_offline_logs') || '[]'),
  revealedKyc: {}
};

document.documentElement.setAttribute('data-theme', state.theme);

let onRender = () => {};
export function setRenderCallback(fn) {
  onRender = fn;
}
export function triggerRender() {
  onRender();
}

export const DEMO_PERSONAS = [
  { label: 'Operator • Ananya Rao', sub: 'Links Owners, Listings, Maps & Inquiries (PIN: 123456)', phone: '9000011000', role: 'operator', secret: '123456', badge: 'Operator' },
  { label: 'Owner A • Meera Sharma', sub: 'Skyline Residency (PIN: 246810)', phone: '9820011001', role: 'owner', secret: '246810', badge: 'Owner DB #1' },
  { label: 'Owner B • Vikram Nair', sub: 'Palm Grove Suites (PIN: 135790)', phone: '9845022002', role: 'owner', secret: '135790', badge: 'Owner DB #2' },
  { label: 'Resident • Riya Verma', sub: 'Flat 102 (Join Code: 1020)', phone: '9876543210', role: 'resident', secret: '1020', badge: 'Resident' },
  { label: 'Watchman • Ramesh Kumar', sub: 'Gate Security (PIN: 1122)', phone: '9123456789', role: 'watchman', secret: '1122', badge: 'Security' }
];

export function toast(msg, tone = 'info') {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = 'toast';
  const color = tone === 'error' ? 'var(--rose)' : tone === 'success' ? 'var(--emerald)' : 'var(--accent)';
  el.innerHTML = `<span style="width:8px;height:8px;border-radius:99px;background:${color}"></span><span>${esc(msg)}</span>`;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

/** Reads an uploaded camera/gallery image file as base64 data URL. */
export function readImageFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('No file selected.'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read image file.'));
    reader.readAsDataURL(file);
  });
}

export async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && state.token && !path.startsWith('/api/auth/')) {
      logout();
      throw new Error(data.error || 'Session expired. Please sign in again.');
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function saveSession({ token, user, activeWorkspace, workspaces, requiresMpin = false }) {
  state.token = token;
  state.user = user;
  state.activeWorkspace = activeWorkspace;
  state.workspaces = workspaces || state.workspaces;
  state.requiresMpin = requiresMpin;
  localStorage.setItem('nivas_token', token);
  localStorage.setItem('nivas_user', JSON.stringify(user));
  localStorage.setItem('nivas_workspace', JSON.stringify(activeWorkspace));
  localStorage.setItem('nivas_workspaces', JSON.stringify(state.workspaces));
}

export function logout() {
  const prevToken = state.token;
  if (prevToken) {
    fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${prevToken}` } }).catch(() => {});
  }
  state.token = null;
  state.user = null;
  state.activeWorkspace = null;
  state.workspaces = [];
  state.dashboard = null;
  state.selectedRoomId = null;
  state.requiresMpin = false;
  state.authView = 'login';
  state.authStep = 'phone';
  state.authSecret = '';
  localStorage.removeItem('nivas_token');
  localStorage.removeItem('nivas_user');
  localStorage.removeItem('nivas_workspace');
  localStorage.removeItem('nivas_workspaces');
  triggerRender();
}

export async function loadDashboard() {
  if (!state.token || state.requiresMpin) return;
  try {
    const role = state.activeWorkspace?.role;
    if (role === 'operator') {
      state.dashboard = await api('/api/operator/dashboard');
    } else if (role === 'owner') {
      state.dashboard = await api('/api/owner/dashboard');
    } else if (role === 'resident') {
      state.dashboard = await api('/api/resident/dashboard');
    } else {
      state.dashboard = await api('/api/watchman/dashboard');
    }
    triggerRender();
  } catch (err) {
    toast(err.message, 'error');
    if (err.message.includes('Unauthorized') || err.message.includes('Authentication')) logout();
  }
}

export function toggleTheme() {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', state.theme);
  localStorage.setItem('nivas_theme', state.theme);
  triggerRender();
}

export async function loadPublicFlats() {
  const f = state.discoveryFilter;
  const params = new URLSearchParams();
  if (f.q) params.set('q', f.q);
  if (f.unit_type && f.unit_type !== 'all') params.set('unit_type', f.unit_type);
  if (f.amenity) params.set('amenity', f.amenity);
  if (f.max_road_km) params.set('max_road_km', f.max_road_km);
  state.publicListings = await api(`/api/public/flats?${params.toString()}`);
  if (!state.selectedListingRoomId && state.publicListings.listings.length) {
    state.selectedListingRoomId = state.publicListings.listings[0].room_id;
  }
}

/* ---------------------------------------------------------------------------
 * 1-Click Free WhatsApp Message Builders (`wa.me`)
 * ------------------------------------------------------------------------- */
export function whatsappUrl(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  const target = digits.length === 10 ? `91${digits}` : digits;
  const encoded = encodeURIComponent(String(text || '').trim());
  return target ? `https://wa.me/${target}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function buildBillWhatsappMsg({ businessName, room, bill }) {
  const t = room.tenancy || {};
  const lines = [
    `Hello ${t.head_name || 'Resident'},`,
    `${bill.billing_month} Bill • ${room.building_name || businessName || ''} Flat ${room.room_number}:`,
    `• Rent: ${inr(bill.base_rent)}`
  ];
  if (bill.monthly_maintenance) lines.push(`• Maintenance: ${inr(bill.monthly_maintenance)}`);
  if (bill.electricity_charge) lines.push(`• Electricity (${bill.units_consumed} kWh): ${inr(bill.electricity_charge)}`);
  if (bill.watchman_charge) lines.push(`• Security: ${inr(bill.watchman_charge)}`);
  if (bill.water_tanker_share) lines.push(`• Water Tanker: ${inr(bill.water_tanker_share)}`);
  if (bill.extra_charges_total) lines.push(`• Extra: ${inr(bill.extra_charges_total)}`);
  lines.push(`Total Due: ${inr(bill.balance_due)}`);
  if (bill.upi_intent) lines.push(`UPI Link: ${bill.upi_intent}`);
  return lines.join('\n');
}

export function buildReceiptWhatsappMsg({ rcpt, businessName }) {
  return [
    `Receipt Confirmed (${businessName || rcpt.building_name || 'NivasOS'})`,
    `• No: ${rcpt.receipt_number}`,
    `• Flat: ${rcpt.room_number} (${rcpt.resident_name})`,
    `• Month: ${rcpt.billing_month} | Paid: ${inr(rcpt.total_paid)}`,
    `• Ref: ${rcpt.gateway_ref || 'Verified'}`
  ].join('\n');
}

export function buildTankerWhatsappMsg({ charge, businessName }) {
  const splitLine = charge.split_mode === 'all_flats'
    ? `Per Flat (${charge.total_flats} flats): ${inr(charge.per_flat_share)}`
    : 'Single flat';
  return [
    `${charge.charge_type === 'tanker_bill' ? 'Water Tanker Bill' : 'Extra Charge'} (${businessName || 'NivasOS'})`,
    `• ${charge.building_name || 'Building'} • ${charge.title} (${charge.billing_month})`,
    `• Total: ${inr(charge.total_amount)} | ${splitLine}`
  ].join('\n');
}

export function buildTankerSplitWhatsappMsg({ split, month, businessName }) {
  return [
    `Tanker Split (${month}) — ${split.building_name || businessName || 'NivasOS'}`,
    `• Total Tanker Cost: ${inr(split.totalTankerCost)}`,
    `• Per Occupied Room: ${inr(split.perRoomShare)} (${split.occupiedCount || 0} rooms)`
  ].join('\n');
}

export function buildResidentWhatsappMsg({ d, bill }) {
  const business = d.owner?.business_name || 'Owner';
  const base = `Hello (${business}),\n${d.tenancy?.head_name || 'Resident'} • Flat ${d.room?.room_number}.`;
  return bill && bill.balance_due > 0
    ? `${base}\nUpdate on ${d.current_month} bill (${inr(bill.balance_due)}).`
    : `${base}\nMessage regarding ${d.current_month}.`;
}
