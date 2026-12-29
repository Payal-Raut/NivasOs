import './env.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  decryptField,
  encryptField,
  hasDefaultDevSecrets,
  hashSecret,
  hmacBlindIndex,
  maskDocNumber,
  maskPhone,
  signJwt,
  verifyJwt,
  verifySecret,
  verifyWebhookSignature
} from './crypto.mjs';
import { generateDualReceiptPdf, generateWatermarkedKycPdf } from './pdf.mjs';
import { buildUpiPaymentIntent, dispatchNotification } from './providers.mjs';
import {
  getDbIsolationOverview,
  initStorage,
  provisionNewOwnerDb,
  readCentralDb,
  readOwnerDb,
  resolveOwnerDbMeta,
  saveCentralDb,
  saveOwnerDb
} from './db-router.mjs';
import {
  calculateTankerShareForRoom,
  computeMonthlyBillPreview,
  computeMoveOutSettlement,
  getActiveTermsVersion,
  isMeteredElectricity,
  issueLockedDualReceipt,
  runIdempotentRentCycle,
  verifyReceiptIntegrity
} from './billing.mjs';

function getCurrentBillingMonth() {
  return new Date().toISOString().slice(0, 7);
}

function isProductionMode() {
  return process.env.NIVAS_ENV === 'production' || process.env.NODE_ENV === 'production';
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3080);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json'
};

// In-memory rate limiters (production multi-instance: Redis sliding window)
const otpRateMap = new Map();
const mpinRateMap = new Map();
const loginRateMap = new Map();

function checkAttemptLockout(rateMap, key, maxFailures = 5) {
  const now = Date.now();
  const entry = rateMap.get(key);
  if (!entry) return { locked: false };
  if (now > entry.resetAt) {
    rateMap.delete(key);
    return { locked: false };
  }
  if (entry.failures >= maxFailures) {
    return { locked: true, retryAfterSeconds: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { locked: false };
}

function recordAttemptFailure(rateMap, key, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const prev = rateMap.get(key);
  if (!prev || now > prev.resetAt) {
    rateMap.set(key, { failures: 1, resetAt: now + windowMs });
  } else {
    prev.failures += 1;
  }
}

function clearAttemptFailures(rateMap, key) {
  rateMap.delete(key);
}

const checkMpinLockout = (userId) => checkAttemptLockout(mpinRateMap, userId);
const recordMpinFailure = (userId) => recordAttemptFailure(mpinRateMap, userId);
const clearMpinFailures = (userId) => clearAttemptFailures(mpinRateMap, userId);

function deriveDeviceLabel(req, bodyLabel) {
  if (bodyLabel && String(bodyLabel).trim()) return String(bodyLabel).trim().slice(0, 120);
  const ua = String(req.headers['user-agent'] || 'Web Client').slice(0, 80);
  return ua || 'Web Client';
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendPdf(res, filename, pdfBuffer) {
  const safeName = String(filename || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Content-Length': pdfBuffer.length,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store'
  });
  res.end(pdfBuffer);
}

async function readRawBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 2 * 1024 * 1024) throw new Error('Payload too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readBody(req) {
  const raw = await readRawBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON payload');
  }
}

function sendCsv(res, filename, csvText) {
  const safeName = String(filename || 'export.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
  const buf = Buffer.from(csvText, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${safeName}"`,
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function csvEscape(val) {
  const str = String(val ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function getAuthSession(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const decoded = verifyJwt(token);
  if (!decoded) return null;

  const central = readCentralDb();
  const user = central.users.find((u) => u.id === decoded.user_id);
  if (!user || user.status !== 'active') return null;

  if (decoded.device_id) {
    const dev = central.trusted_devices.find((d) => d.id === decoded.device_id && d.user_id === user.id);
    if (!dev || dev.revoked_at) return null;
  }
  return decoded;
}

function addAudit(tenantDb, { userId, role, action, resourceType, resourceId, summary }) {
  tenantDb.audit_logs.unshift({
    id: crypto.randomUUID(),
    actor_user_id: userId,
    actor_role: role,
    action,
    resource_type: resourceType,
    resource_id: resourceId || null,
    summary,
    created_at: new Date().toISOString()
  });
}

function formatAssignmentSummary(central, assignment) {
  const owner = central.owners_registry.find((o) => o.owner_id === assignment.owner_id);
  let buildingName = null;
  let roomNumber = null;
  if (owner) {
    try {
      const odb = readOwnerDb(owner.owner_id);
      const b = odb.buildings.find((x) => x.id === assignment.building_id);
      const r = odb.rooms.find((x) => x.id === assignment.room_id);
      buildingName = b?.name || null;
      roomNumber = r?.room_number || null;
    } catch {
      // Ignore if DB missing
    }
  }
  return {
    assignment_id: assignment.id,
    owner_id: assignment.owner_id,
    business_name: owner?.business_name || assignment.owner_id,
    db_name: owner?.db_name || '',
    role: assignment.role,
    building_id: assignment.building_id,
    building_name: buildingName,
    room_id: assignment.room_id,
    room_number: roomNumber,
    status: assignment.status
  };
}

function getPastResidentSummary(db, roomId) {
  const past = db.tenancies
    .filter((t) => t.room_id === roomId && t.status === 'moved_out')
    .sort((a, b) => (b.move_out_settled_at || b.move_in_date || '').localeCompare(a.move_out_settled_at || a.move_in_date || ''));
  const prev = past[0];
  if (!prev) return null;

  const readings = db.meter_readings
    .filter((m) => m.tenancy_id === prev.id)
    .sort((a, b) => (b.captured_at || '').localeCompare(a.captured_at || ''));
  const handover = db.handover_checklists.find((h) => h.tenancy_id === prev.id && h.phase === 'move_in');
  return {
    resident_name: prev.head_name,
    move_in_date: prev.move_in_date,
    move_out_date: (prev.move_out_settled_at || '').slice(0, 10) || prev.move_out_requested_at || null,
    last_meter_reading: readings[0]?.current_units ?? null,
    paint_condition: handover?.paint_condition || null,
    hall_paint_color: handover?.hall_paint_color || null
  };
}

function getUserPhone(central, userId) {
  if (!userId) return null;
  const usr = central.users.find((u) => u.id === userId);
  if (!usr?.phone_encrypted) return null;
  try {
    return decryptField(usr.phone_encrypted);
  } catch {
    return null;
  }
}

function buildOwnerDashboard(ownerId, userId) {
  const central = readCentralDb();
  const ownerMeta = resolveOwnerDbMeta(ownerId);
  const db = readOwnerDb(ownerId);
  const currentMonth = getCurrentBillingMonth();

  const enrichedRooms = db.rooms.map((room) => {
    const tenancy = db.tenancies.find(
      (t) => t.room_id === room.id && ['invited', 'onboarding', 'active', 'notice'].includes(t.status)
    ) || null;
    let terms = null;
    let termsHistory = [];
    let currentBill = null;
    let family = [];
    let kyc = [];
    let handover = [];
    let readings = [];

    if (tenancy) {
      terms = getActiveTermsVersion(db, tenancy.id);
      termsHistory = db.tenancy_terms_versions
        .filter((v) => v.tenancy_id === tenancy.id)
        .sort((a, b) => b.version_num - a.version_num);
      currentBill = computeMonthlyBillPreview(db, tenancy.id, currentMonth);
      if (currentBill && currentBill.balance_due > 0) {
        currentBill = {
          ...currentBill,
          upi_intent: buildUpiPaymentIntent({
            payeeName: ownerMeta?.business_name,
            amount: currentBill.balance_due,
            receiptNote: `NivasOS Room ${room.room_number} ${currentMonth}`
          })
        };
      }
      family = db.family_members.filter((f) => f.tenancy_id === tenancy.id);
      kyc = db.kyc_documents
        .filter((k) => k.tenancy_id === tenancy.id)
        .map((k) => ({
          id: k.id,
          member_name: k.member_name,
          doc_type: k.doc_type,
          doc_number_masked: k.doc_number_masked,
          s3_object_key: k.s3_object_key,
          consent_accepted_at: k.consent_accepted_at,
          verified_by_owner_at: k.verified_by_owner_at,
          purge_after_date: k.purge_after_date
        }));
      handover = db.handover_checklists.filter((h) => h.tenancy_id === tenancy.id);
      readings = db.meter_readings
        .filter((m) => m.tenancy_id === tenancy.id)
        .sort((a, b) => b.captured_at.localeCompare(a.captured_at));
    }
    const roomReceipts = db.rent_receipts
      .filter((r) => (tenancy && r.tenancy_id === tenancy.id) || r.room_number === room.room_number)
      .sort((a, b) => (b.issued_at || '').localeCompare(a.issued_at || ''));

    const bld = db.buildings.find((b) => b.id === room.building_id);
    return {
      ...room,
      building_name: bld?.name || '',
      tenancy: tenancy ? { ...tenancy, head_phone: getUserPhone(central, tenancy.head_user_id) } : null,
      previous_resident: getPastResidentSummary(db, room.id),
      active_terms: terms,
      terms_history: termsHistory,
      current_bill: currentBill,
      family_members: family,
      kyc_documents: kyc,
      handover_checklists: handover,
      meter_readings: readings,
      receipts: roomReceipts
    };
  });

  const occupiedRooms = enrichedRooms.filter((r) => r.status !== 'vacant');
  const totalExpected = enrichedRooms.reduce((s, r) => s + (r.current_bill?.total_due || 0), 0);
  const totalCollected = enrichedRooms.reduce((s, r) => s + (r.current_bill?.total_paid || 0), 0);
  const avgRating = db.staff_ratings.length
    ? Number((db.staff_ratings.reduce((s, r) => s + r.stars, 0) / db.staff_ratings.length).toFixed(1))
    : 5.0;

  const tankerSummaryByBuilding = db.buildings.map((b) => ({
    building_id: b.id,
    building_name: b.name,
    ...calculateTankerShareForRoom(db, b.id, currentMonth)
  }));

  const staffDevices = central.trusted_devices.filter((d) => {
    const asg = central.user_assignments.find(
      (a) => a.owner_id === ownerId && a.user_id === d.user_id
    );
    return Boolean(asg) && !d.revoked_at;
  }).map((d) => {
    const usr = central.users.find((u) => u.id === d.user_id);
    const asg = central.user_assignments.find((a) => a.owner_id === ownerId && a.user_id === d.user_id);
    return {
      ...d,
      user_name: usr?.display_name || 'User',
      role: asg?.role || 'user'
    };
  });

  const staffMembers = central.user_assignments
    .filter((a) => a.owner_id === ownerId && ['watchman', 'cleaner'].includes(a.role) && a.status !== 'revoked')
    .map((a) => {
      const usr = central.users.find((u) => u.id === a.user_id);
      const bld = db.buildings.find((b) => b.id === a.building_id);
      return {
        assignment_id: a.id,
        user_id: a.user_id,
        display_name: usr?.display_name || 'Staff Member',
        phone_masked: usr?.phone_masked || '',
        role: a.role,
        building_id: a.building_id,
        building_name: bld?.name || 'All Buildings',
        join_code_hint: a.invite_code_plain_hint || null,
        status: a.status
      };
    });

  return {
    owner: ownerMeta,
    current_month: currentMonth,
    kpis: {
      total_buildings: db.buildings.length,
      total_rooms: db.rooms.length,
      occupied_rooms: occupiedRooms.length,
      occupancy_pct: db.rooms.length ? Math.round((occupiedRooms.length / db.rooms.length) * 100) : 0,
      monthly_expected: totalExpected,
      monthly_collected: totalCollected,
      monthly_pending: Math.max(0, totalExpected - totalCollected),
      open_tickets: db.tickets.filter((t) => t.status === 'open' || t.status === 'in_progress').length,
      watchman_avg_rating: avgRating
    },
    buildings: db.buildings,
    rooms: enrichedRooms,
    watchman_logs: [...db.watchman_daily_logs].sort((a, b) => b.captured_offline_at.localeCompare(a.captured_offline_at)),
    tanker_splits: tankerSummaryByBuilding,
    extra_charges: [...(db.extra_charges || [])].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '')),
    staff_members: staffMembers,
    staff_ratings: db.staff_ratings,
    tickets: [...db.tickets].sort((a, b) => b.created_at.localeCompare(a.created_at)),
    rent_receipts: [...db.rent_receipts].sort((a, b) => b.issued_at.localeCompare(a.issued_at)),
    notifications_log: db.notifications_log.slice(0, 20),
    audit_logs: db.audit_logs.slice(0, 30),
    trusted_devices: staffDevices,
    db_isolation_overview: getDbIsolationOverview(ownerId),
    actor_user_id: userId
  };
}

function buildResidentDashboard(session) {
  const db = readOwnerDb(session.owner_id);
  const ownerMeta = resolveOwnerDbMeta(session.owner_id);
  const currentMonth = getCurrentBillingMonth();

  const tenancy = db.tenancies.find(
    (t) => t.room_id === session.room_id && ['invited', 'onboarding', 'active', 'notice'].includes(t.status)
  ) || db.tenancies.find(
    (t) => t.head_user_id === session.user_id && ['invited', 'onboarding', 'active', 'notice'].includes(t.status)
  );

  if (!tenancy) {
    return { owner: ownerMeta, tenancy: null };
  }

  const room = db.rooms.find((r) => r.id === tenancy.room_id);
  const building = db.buildings.find((b) => b.id === room.building_id);
  const terms = getActiveTermsVersion(db, tenancy.id);
  const bill = computeMonthlyBillPreview(db, tenancy.id, currentMonth);
  const upiIntent = bill && bill.balance_due > 0
    ? buildUpiPaymentIntent({
        payeeName: ownerMeta?.business_name,
        amount: bill.balance_due,
        receiptNote: `NivasOS Room ${room.room_number} ${currentMonth}`
      })
    : null;
  const family = db.family_members.filter((f) => f.tenancy_id === tenancy.id);
  const kyc = db.kyc_documents
    .filter((k) => k.tenancy_id === tenancy.id)
    .map((k) => ({
      id: k.id,
      member_name: k.member_name,
      doc_type: k.doc_type,
      doc_number_masked: k.doc_number_masked,
      consent_accepted_at: k.consent_accepted_at,
      verified_by_owner_at: k.verified_by_owner_at
    }));
  const handover = db.handover_checklists.find((h) => h.tenancy_id === tenancy.id && h.phase === 'move_in') || null;
  const receipts = db.rent_receipts
    .filter((r) => r.tenancy_id === tenancy.id)
    .sort((a, b) => b.issued_at.localeCompare(a.issued_at));
  const tickets = db.tickets
    .filter((t) => t.tenancy_id === tenancy.id)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const myRating = db.staff_ratings.find(
    (r) => r.tenancy_id === tenancy.id && r.rating_month === currentMonth
  ) || null;
  const readings = db.meter_readings
    .filter((m) => m.tenancy_id === tenancy.id)
    .sort((a, b) => b.captured_at.localeCompare(a.captured_at));

  return {
    owner: ownerMeta,
    owner_contact_phone: getUserPhone(readCentralDb(), ownerMeta?.primary_user_id),
    building,
    room,
    tenancy,
    previous_resident: getPastResidentSummary(db, room.id),
    terms,
    current_bill: bill ? { ...bill, upi_intent: upiIntent } : null,
    family_members: family,
    kyc_documents: kyc,
    handover_checklist: handover,
    receipts,
    tickets,
    meter_readings: readings,
    my_staff_rating: myRating,
    current_month: currentMonth
  };
}

function buildWatchmanDashboard(session) {
  const db = readOwnerDb(session.owner_id);
  const ownerMeta = resolveOwnerDbMeta(session.owner_id);
  const building = db.buildings.find((b) => b.id === session.building_id) || db.buildings[0];
  const currentMonth = getCurrentBillingMonth();

  const buildingRooms = db.rooms
    .filter((r) => r.building_id === building.id)
    .map((r) => {
      const tenancy = db.tenancies.find((t) => t.room_id === r.id && ['active', 'notice', 'onboarding'].includes(t.status));
      const terms = tenancy ? getActiveTermsVersion(db, tenancy.id) : null;
      const readings = tenancy
        ? db.meter_readings.filter((m) => m.tenancy_id === tenancy.id).sort((a, b) => b.captured_at.localeCompare(a.captured_at))
        : [];
      return {
        id: r.id,
        room_number: r.room_number,
        floor_number: r.floor_number,
        status: r.status,
        tenancy_id: tenancy?.id || null,
        resident_name: tenancy?.head_name || 'Vacant',
        electricity_mode: terms?.electricity_mode || null,
        last_units: readings[0]?.current_units ?? 0,
        last_reading_month: readings[0]?.billing_month || null
      };
    });

  const logs = db.watchman_daily_logs
    .filter((l) => l.building_id === building.id)
    .sort((a, b) => b.captured_offline_at.localeCompare(a.captured_offline_at));

  const ratings = db.staff_ratings.filter((r) => r.building_id === building.id);
  const avgStars = ratings.length
    ? Number((ratings.reduce((s, r) => s + r.stars, 0) / ratings.length).toFixed(1))
    : 5.0;

  return {
    owner: ownerMeta,
    building,
    rooms: buildingRooms,
    logs,
    avg_stars: avgStars,
    ratings_count: ratings.length,
    current_month: currentMonth
  };
}

async function handleApi(req, res, urlPath, searchParams = new URLSearchParams()) {
  try {
    // ------------------------------------------------------------------
    // 0. HEALTH CHECK, PUBLIC QR VERIFICATION, WEBHOOKS & 60s VAULT URLs
    // ------------------------------------------------------------------
    if (req.method === 'GET' && urlPath === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        status: 'healthy',
        env: isProductionMode() ? 'production' : 'development',
        storage: 'isolated_json',
        uptime_seconds: Math.round(process.uptime()),
        timestamp: new Date().toISOString()
      });
    }

    const publicVerifyMatch = urlPath.match(/^\/api\/public\/verify-receipt\/([^/]+)$/);
    if (req.method === 'GET' && publicVerifyMatch) {
      const receiptNumber = decodeURIComponent(publicVerifyMatch[1]);
      const central = readCentralDb();
      for (const reg of central.owners_registry) {
        try {
          const db = readOwnerDb(reg.owner_id);
          const rcpt = db.rent_receipts.find((r) => r.receipt_number === receiptNumber);
          if (rcpt) {
            return sendJson(res, 200, {
              ok: true,
              integrity_valid: verifyReceiptIntegrity(rcpt),
              receipt_number: rcpt.receipt_number,
              building_name: rcpt.building_name,
              billing_month: rcpt.billing_month,
              total_paid: rcpt.total_paid,
              issued_at: rcpt.issued_at,
              payload_sha256: rcpt.payload_sha256,
              locked: Boolean(rcpt.locked)
            });
          }
        } catch {
          // Skip unavailable tenant DB
        }
      }
      return sendJson(res, 404, { ok: false, error: 'Receipt number not found.' });
    }

    if (req.method === 'POST' && urlPath === '/api/webhooks/payment') {
      const raw = await readRawBody(req);
      const signature = req.headers['x-nivas-signature'];
      if (!verifyWebhookSignature(raw, signature)) {
        return sendJson(res, 401, { error: 'Invalid webhook signature.' });
      }
      let body;
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON payload.' });
      }
      const ownerId = String(body.owner_id || '').trim();
      const tenancyId = String(body.tenancy_id || '').trim();
      const gatewayRef = String(body.gateway_ref || '').trim();
      const billingMonth = String(body.billing_month || getCurrentBillingMonth()).trim();
      const amount = Number(body.amount);
      if (!ownerId || !tenancyId || !gatewayRef || !Number.isFinite(amount) || amount <= 0) {
        return sendJson(res, 400, { error: 'Missing required payment webhook fields.' });
      }

      const db = readOwnerDb(ownerId);
      const tenancy = db.tenancies.find((t) => t.id === tenancyId && t.status !== 'moved_out');
      if (!tenancy) {
        return sendJson(res, 404, { error: 'Active tenancy not found for webhook.' });
      }

      const existing = db.rent_receipts.find((r) => r.gateway_ref === gatewayRef);
      if (existing) {
        return sendJson(res, 200, { ok: true, idempotent_replay: true, receipt: existing });
      }

      const receipt = issueLockedDualReceipt(db, {
        tenancyId,
        billingMonth,
        amount,
        paymentMode: body.payment_mode || 'upi_webhook',
        gatewayRef,
        actorUserId: 'webhook_gateway'
      });
      addAudit(db, {
        userId: 'webhook_gateway',
        role: 'system',
        action: 'WEBHOOK_PAYMENT_CAPTURED',
        resourceType: 'rent_receipt',
        resourceId: receipt.id,
        summary: `Verified gateway webhook ${gatewayRef} for ₹${amount}; issued ${receipt.receipt_number}`
      });
      saveOwnerDb(ownerId, db);
      return sendJson(res, 200, { ok: true, idempotent_replay: false, receipt });
    }

    const kycDocMatch = urlPath.match(/^\/api\/owner\/kyc\/([^/]+)\/document$/);
    if (req.method === 'GET' && kycDocMatch) {
      const kycId = kycDocMatch[1];
      const tokenParam = searchParams.get('token') || '';
      const claims = verifyJwt(tokenParam);
      if (!claims || claims.purpose !== 'kyc_signed_url' || claims.kyc_id !== kycId) {
        return sendJson(res, 401, { error: 'Signed KYC URL expired or invalid.' });
      }
      const db = readOwnerDb(claims.owner_id);
      const doc = db.kyc_documents.find((k) => k.id === kycId);
      if (!doc) return sendJson(res, 404, { error: 'KYC document not found.' });
      const decryptedNumber = decryptField(doc.doc_number_encrypted);
      const pdfBuf = generateWatermarkedKycPdf(doc, decryptedNumber, claims.watermark);
      return sendPdf(res, `KYC-${doc.doc_type}-${kycId}.pdf`, pdfBuf);
    }

function matchesSelectedRole(assignmentRole, selectedRole) {
  if (!selectedRole) return true;
  if (selectedRole === 'watchman') return assignmentRole === 'watchman' || assignmentRole === 'cleaner';
  return assignmentRole === selectedRole;
}

function issueWorkspaceSession({ req, user, selectedRole, deviceLabel, verifiedWithSecret = false }) {
  const freshCentral = readCentralDb();
  const allAssignments = freshCentral.user_assignments
    .filter((a) => a.user_id === user.id && a.status !== 'revoked')
    .map((a) => formatAssignmentSummary(freshCentral, a));

  if (allAssignments.length === 0) {
    return { ok: false, status: 403, error: 'No active property workspace assigned to this number.' };
  }

  const assignments = allAssignments.filter((a) => matchesSelectedRole(a.role, selectedRole));
  if (assignments.length === 0) {
    return {
      ok: false,
      status: 403,
      error: `This mobile number is not registered as a ${selectedRole}. Please select your assigned role.`
    };
  }

  const label = deriveDeviceLabel(req, deviceLabel);
  const nowIso = new Date().toISOString();
  let device = freshCentral.trusted_devices.find(
    (d) => d.user_id === user.id && d.device_label === label && !d.revoked_at
  );
  if (device) {
    device.last_seen_at = nowIso;
  } else {
    device = {
      id: `dev_${crypto.randomBytes(4).toString('hex')}`,
      user_id: user.id,
      device_label: label,
      is_trusted: true,
      last_seen_at: nowIso,
      revoked_at: null
    };
    freshCentral.trusted_devices.push(device);
  }
  saveCentralDb(freshCentral);

  const active = assignments[0];
  const requiresMpin = !verifiedWithSecret && active.role === 'owner' && Boolean(user.mpin_hash);
  const token = signJwt({
    user_id: user.id,
    display_name: user.display_name,
    phone_masked: user.phone_masked,
    owner_id: active.owner_id,
    role: active.role,
    building_id: active.building_id,
    room_id: active.room_id,
    device_id: device.id,
    mpin_verified: verifiedWithSecret || !requiresMpin
  });

  return {
    ok: true,
    status: 200,
    payload: {
      token,
      requires_mpin: requiresMpin,
      device_id: device.id,
      user: {
        id: user.id,
        display_name: user.display_name,
        phone_masked: user.phone_masked,
        has_mpin: Boolean(user.mpin_hash),
        has_password: Boolean(user.password_hash)
      },
      active_workspace: active,
      workspaces: assignments
    }
  };
}

    // ------------------------------------------------------------------
    // 1. AUTHENTICATION & WORKSPACE ROUTING (Central Control-Plane DB)
    // ------------------------------------------------------------------
    if (req.method === 'POST' && urlPath === '/api/auth/login') {
      const body = await readBody(req);
      const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
      const secret = String(body.secret || body.password || body.pin || '').trim();
      const selectedRole = body.role ? String(body.role).trim().toLowerCase() : null;
      if (phone.length !== 10) {
        return sendJson(res, 400, { error: 'Enter a valid 10-digit mobile number.' });
      }
      if (secret.length < 4) {
        return sendJson(res, 400, { error: 'Enter your Password, PIN, or 4-digit Join Code.' });
      }

      const lock = checkAttemptLockout(loginRateMap, phone);
      if (lock.locked) {
        return sendJson(res, 429, { error: `Too many failed login attempts. Try again in ${lock.retryAfterSeconds}s.` });
      }

      const central = readCentralDb();
      const phoneHmac = hmacBlindIndex(phone);
      const user = central.users.find((u) => u.phone_hmac === phoneHmac);
      if (!user) {
        recordAttemptFailure(loginRateMap, phone);
        return sendJson(res, 401, { error: 'Account not found for this mobile number. New Owners can click New Owner Signup.' });
      }

      const userAssignments = central.user_assignments.filter(
        (a) => a.user_id === user.id && a.status !== 'revoked'
      );
      const matchingAssignments = userAssignments.filter((a) => matchesSelectedRole(a.role, selectedRole));
      if (matchingAssignments.length === 0) {
        return sendJson(res, 403, {
          error: `This mobile number is not registered as a ${selectedRole || 'user'}. Please choose your assigned role.`
        });
      }

      const verifiedPassword = Boolean(user.password_hash && verifySecret(secret, user.password_hash));
      const verifiedMpin = Boolean(user.mpin_hash && verifySecret(secret, user.mpin_hash));
      const matchedJoinAsg = matchingAssignments.find(
        (a) => a.invite_code_hash && verifySecret(secret, a.invite_code_hash)
      );

      if (!verifiedPassword && !verifiedMpin && !matchedJoinAsg) {
        recordAttemptFailure(loginRateMap, phone);
        return sendJson(res, 401, { error: 'Incorrect Password, PIN, or Join Code.' });
      }

      clearAttemptFailures(loginRateMap, phone);
      if (matchedJoinAsg && body.new_pin && String(body.new_pin).trim().length >= 4) {
        const nextPin = String(body.new_pin).trim();
        user.password_hash = hashSecret(nextPin);
        saveCentralDb(central);
      }

      const issued = issueWorkspaceSession({
        req,
        user,
        selectedRole,
        deviceLabel: body.device_label,
        verifiedWithSecret: true
      });
      return sendJson(res, issued.status, issued.ok ? issued.payload : { error: issued.error });
    }

    if (req.method === 'POST' && urlPath === '/api/auth/signup-owner') {
      const body = await readBody(req);
      const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
      const displayName = String(body.display_name || '').trim();
      const businessName = String(body.business_name || '').trim();
      const secret = String(body.password || body.pin || body.mpin || '').trim();

      if (phone.length !== 10) {
        return sendJson(res, 400, { error: 'Enter a valid 10-digit Indian mobile number.' });
      }
      if (!displayName) {
        return sendJson(res, 400, { error: 'Your full name is required.' });
      }
      if (secret.length < 4) {
        return sendJson(res, 400, { error: 'Create a Password or PIN of at least 4 characters (6 digits recommended).' });
      }

      const central = readCentralDb();
      const phoneHmac = hmacBlindIndex(phone);
      const existing = central.users.find((u) => u.phone_hmac === phoneHmac);
      if (existing) {
        return sendJson(res, 409, { error: 'This mobile number is already registered. Please Sign In instead.' });
      }

      const user = {
        id: `usr_${crypto.randomBytes(4).toString('hex')}`,
        phone_hmac: phoneHmac,
        phone_encrypted: encryptField(phone),
        phone_masked: maskPhone(phone),
        display_name: displayName,
        password_hash: hashSecret(secret),
        mpin_hash: /^\d{6}$/.test(secret) ? hashSecret(secret) : null,
        status: 'active'
      };
      central.users.push(user);
      saveCentralDb(central);

      provisionNewOwnerDb({
        userId: user.id,
        businessName: businessName || `${displayName}'s Properties`
      });

      const issued = issueWorkspaceSession({
        req,
        user,
        selectedRole: 'owner',
        deviceLabel: body.device_label,
        verifiedWithSecret: true
      });
      return sendJson(res, issued.ok ? 201 : issued.status, issued.ok ? issued.payload : { error: issued.error });
    }

    if (req.method === 'POST' && urlPath === '/api/auth/request-otp') {
      const body = await readBody(req);
      const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
      if (phone.length !== 10) {
        return sendJson(res, 400, { error: 'Enter a valid 10-digit Indian mobile number.' });
      }

      const now = Date.now();
      const rate = otpRateMap.get(phone) || { count: 0, resetAt: now + 15 * 60 * 1000 };
      if (now > rate.resetAt) {
        rate.count = 0;
        rate.resetAt = now + 15 * 60 * 1000;
      }
      if (rate.count >= 15) {
        return sendJson(res, 429, { error: 'OTP rate limit reached. Try again in 15 minutes.' });
      }
      rate.count += 1;
      otpRateMap.set(phone, rate);

      const central = readCentralDb();
      const prod = isProductionMode();
      const otpCode = prod ? String(crypto.randomInt(100000, 999999)) : '482910';
      const phoneHmac = hmacBlindIndex(phone);
      const channel = body.channel === 'sms' ? 'sms' : 'whatsapp';

      central.otp_challenges = central.otp_challenges.filter((c) => c.phone_hmac !== phoneHmac);
      central.otp_challenges.push({
        id: crypto.randomUUID(),
        phone_hmac: phoneHmac,
        otp_hash: hashSecret(otpCode),
        channel,
        attempts: 0,
        expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        consumed_at: null
      });
      saveCentralDb(central);

      const dispatchResult = await dispatchNotification({
        channel,
        phone,
        template: 'LOGIN_OTP',
        message: `Your NivasOS verification OTP is ${otpCode}. Valid for 5 minutes.`
      });

      const response = {
        ok: true,
        phone_masked: maskPhone(phone),
        channel,
        delivery_provider: dispatchResult.provider
      };
      if (!prod) {
        response.demo_otp_hint = otpCode;
      }
      return sendJson(res, 200, response);
    }

    if (req.method === 'POST' && urlPath === '/api/auth/verify-otp') {
      const body = await readBody(req);
      const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
      const otp = String(body.otp || '').trim();
      const central = readCentralDb();
      const phoneHmac = hmacBlindIndex(phone);

      const challenge = central.otp_challenges.find(
        (c) => c.phone_hmac === phoneHmac && !c.consumed_at
      );
      if (!challenge || new Date(challenge.expires_at).getTime() < Date.now()) {
        return sendJson(res, 401, { error: 'OTP expired or invalid. Request a new code.' });
      }
      if (challenge.attempts >= 3) {
        return sendJson(res, 429, { error: 'Maximum OTP attempts exceeded.' });
      }

      if (!verifySecret(otp, challenge.otp_hash)) {
        challenge.attempts += 1;
        saveCentralDb(central);
        return sendJson(res, 401, { error: 'Incorrect OTP code.' });
      }
      challenge.consumed_at = new Date().toISOString();

      const selectedRole = body.selected_role ? String(body.selected_role).trim().toLowerCase() : null;
      let user = central.users.find((u) => u.phone_hmac === phoneHmac);
      if (!user) {
        if (selectedRole === 'resident') {
          return sendJson(res, 403, { error: 'No flat invite found for this number. Ask your Property Owner to onboard you first.' });
        }
        if (selectedRole === 'watchman' || selectedRole === 'cleaner') {
          return sendJson(res, 403, { error: 'Watchman/staff accounts must be provisioned by your Property Owner.' });
        }
        // Auto-register new Owner if phone is brand new
        user = {
          id: `usr_${crypto.randomBytes(4).toString('hex')}`,
          phone_hmac: phoneHmac,
          phone_encrypted: encryptField(phone),
          phone_masked: maskPhone(phone),
          display_name: body.display_name || 'New Property Owner',
          mpin_hash: null,
          status: 'active'
        };
        central.users.push(user);
        saveCentralDb(central);
        provisionNewOwnerDb({
          userId: user.id,
          businessName: body.business_name || `${user.display_name}'s Properties`
        });
      } else {
        saveCentralDb(central);
      }

      const issued = issueWorkspaceSession({
        req,
        user,
        selectedRole,
        deviceLabel: body.device_label,
        verifiedWithSecret: false
      });
      return sendJson(res, issued.status, issued.ok ? issued.payload : { error: issued.error });
    }

    if (req.method === 'POST' && urlPath === '/api/auth/verify-mpin') {
      const session = getAuthSession(req);
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });

      const lock = checkMpinLockout(session.user_id);
      if (lock.locked) {
        return sendJson(res, 429, { error: `Too many failed MPIN attempts. Try again in ${lock.retryAfterSeconds}s.` });
      }

      const body = await readBody(req);
      const central = readCentralDb();
      const user = central.users.find((u) => u.id === session.user_id);
      if (!user || !user.mpin_hash) {
        return sendJson(res, 400, { error: 'MPIN not configured for user.' });
      }
      if (!verifySecret(String(body.mpin || ''), user.mpin_hash)) {
        recordMpinFailure(session.user_id);
        return sendJson(res, 401, { error: 'Invalid 6-digit security MPIN.' });
      }
      clearMpinFailures(session.user_id);
      const token = signJwt({ ...session, mpin_verified: true });
      return sendJson(res, 200, { ok: true, token });
    }

    if (req.method === 'POST' && urlPath === '/api/auth/set-mpin') {
      const session = getAuthSession(req);
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
      const body = await readBody(req);
      const newMpin = String(body.mpin || '').trim();
      if (!/^\d{6}$/.test(newMpin)) {
        return sendJson(res, 400, { error: 'MPIN must be exactly 6 numeric digits.' });
      }
      const central = readCentralDb();
      const user = central.users.find((u) => u.id === session.user_id);
      if (!user) return sendJson(res, 404, { error: 'User not found.' });
      if (user.mpin_hash && !verifySecret(String(body.current_mpin || ''), user.mpin_hash)) {
        return sendJson(res, 401, { error: 'Current MPIN is required to change existing MPIN.' });
      }
      user.mpin_hash = hashSecret(newMpin);
      saveCentralDb(central);
      const token = signJwt({ ...session, mpin_verified: true });
      return sendJson(res, 200, { ok: true, token });
    }

    if (req.method === 'POST' && urlPath === '/api/auth/set-pin') {
      const session = getAuthSession(req);
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
      const body = await readBody(req);
      const newPin = String(body.new_pin || body.password || '').trim();
      if (newPin.length < 4) {
        return sendJson(res, 400, { error: 'New Password or PIN must be at least 4 characters.' });
      }
      const central = readCentralDb();
      const user = central.users.find((u) => u.id === session.user_id);
      if (!user) return sendJson(res, 404, { error: 'User not found.' });
      if (user.password_hash && body.current_pin && !verifySecret(String(body.current_pin), user.password_hash)) {
        return sendJson(res, 401, { error: 'Current Password / PIN does not match.' });
      }
      user.password_hash = hashSecret(newPin);
      if (/^\d{6}$/.test(newPin) && session.role === 'owner' && !user.mpin_hash) {
        user.mpin_hash = hashSecret(newPin);
      }
      saveCentralDb(central);
      return sendJson(res, 200, { ok: true, has_password: true });
    }

    if (req.method === 'POST' && urlPath === '/api/auth/logout') {
      const session = getAuthSession(req);
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
      if (session.device_id) {
        const central = readCentralDb();
        const dev = central.trusted_devices.find((d) => d.id === session.device_id && d.user_id === session.user_id);
        if (dev && !dev.revoked_at) {
          dev.revoked_at = new Date().toISOString();
          saveCentralDb(central);
        }
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && urlPath === '/api/auth/switch-workspace') {
      const session = getAuthSession(req);
      if (!session) return sendJson(res, 401, { error: 'Unauthorized' });
      const body = await readBody(req);
      const central = readCentralDb();
      const assignment = central.user_assignments.find(
        (a) => a.id === body.assignment_id && a.user_id === session.user_id && a.status !== 'revoked'
      );
      if (!assignment) {
        return sendJson(res, 403, { error: 'Workspace assignment not permitted.' });
      }
      const user = central.users.find((u) => u.id === session.user_id);
      const summary = formatAssignmentSummary(central, assignment);
      const token = signJwt({
        user_id: user.id,
        display_name: user.display_name,
        phone_masked: user.phone_masked,
        owner_id: summary.owner_id,
        role: summary.role,
        building_id: summary.building_id,
        room_id: summary.room_id,
        device_id: session.device_id || null,
        mpin_verified: session.mpin_verified || summary.role !== 'owner'
      });

      return sendJson(res, 200, { token, active_workspace: summary });
    }

    // All endpoints below require a verified JWT session
    const session = getAuthSession(req);
    if (!session) {
      return sendJson(res, 401, { error: 'Authentication required.' });
    }

    // ------------------------------------------------------------------
    // 2. OWNER COMMAND CENTER APIs (Isolated Owner DB)
    // ------------------------------------------------------------------
    if (urlPath.startsWith('/api/owner/')) {
      if (session.role !== 'owner') {
        return sendJson(res, 403, { error: 'Owner role required for this endpoint.' });
      }
      if (!session.mpin_verified) {
        return sendJson(res, 403, { error: 'Owner MPIN verification required.' });
      }

      if (req.method === 'GET' && urlPath === '/api/owner/dashboard') {
        return sendJson(res, 200, buildOwnerDashboard(session.owner_id, session.user_id));
      }

      if (req.method === 'POST' && urlPath === '/api/owner/billing/run-cycle') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const asOfDate = body.as_of_date || new Date().toISOString().slice(0, 10);
        const billingMonth = body.billing_month || asOfDate.slice(0, 7);
        const forceAllActive = Boolean(body.force_all_active);
        const result = runIdempotentRentCycle(db, { asOfDate, billingMonth, forceAllActive });

        if (result.processed_count > 0) {
          addAudit(db, {
            userId: session.user_id,
            role: 'owner',
            action: 'RENT_CYCLE_EXECUTED',
            resourceType: 'billing_cycle',
            resourceId: billingMonth,
            summary: `Idempotent rent cycle (${billingMonth}): billed ${result.processed_count} room(s), skipped ${result.skipped_duplicates} duplicate(s)`
          });
          saveOwnerDb(session.owner_id, db);
        }

        return sendJson(res, 200, {
          ok: true,
          result,
          dashboard: buildOwnerDashboard(session.owner_id, session.user_id)
        });
      }

      if (req.method === 'POST' && urlPath === '/api/owner/buildings') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const bId = `bld_${crypto.randomBytes(4).toString('hex')}`;
        const totalFloors = Math.min(20, Math.max(1, Number(body.total_floors || 3)));
        const flatsPerFloor = Math.min(12, Math.max(1, Number(body.flats_per_floor || 2)));
        const unitLayout = String(body.unit_layout || 'mixed');
        const allowedUnitTypes = ['1BHK', '2BHK', '3BHK'];
        const requestedTypes = Array.isArray(body.selected_unit_types)
          ? body.selected_unit_types.filter((t) => allowedUnitTypes.includes(t))
          : [];
        const selectedTypes = requestedTypes.length > 0
          ? requestedTypes
          : (allowedUnitTypes.includes(unitLayout) ? [unitLayout] : allowedUnitTypes);

        const building = {
          id: bId,
          name: String(body.name || '').trim() || 'New Apartment',
          address: String(body.address || '').trim() || 'Bengaluru',
          total_floors: totalFloors,
          flats_per_floor: flatsPerFloor,
          selected_unit_types: selectedTypes,
          water_split_rule: body.water_split_rule === 'per_head' ? 'per_head' : 'equal_occupied',
          tank_clean_interval_days: 90,
          last_tank_clean_date: new Date().toISOString().slice(0, 10),
          last_filter_service_date: new Date().toISOString().slice(0, 10)
        };
        db.buildings.push(building);

        let createdCount = 0;
        if (Array.isArray(body.rooms_spec) && body.rooms_spec.length > 0) {
          for (const spec of body.rooms_spec.slice(0, 100)) {
            const floor = Math.max(1, Number(spec.floor_number || 1));
            const uType = allowedUnitTypes.includes(spec.unit_type) ? spec.unit_type : '1BHK';
            db.rooms.push({
              id: `rm_${crypto.randomBytes(4).toString('hex')}`,
              building_id: bId,
              room_number: String(spec.room_number || `${floor}01`).trim(),
              floor_number: floor,
              unit_type: uType,
              status: 'vacant'
            });
            createdCount += 1;
          }
        } else {
          for (let f = 1; f <= totalFloors; f += 1) {
            for (let j = 1; j <= flatsPerFloor; j += 1) {
              const roomNum = `${f}${String(j).padStart(2, '0')}`;
              const unitType = selectedTypes[(f + j - 2) % selectedTypes.length];
              db.rooms.push({
                id: `rm_${crypto.randomBytes(4).toString('hex')}`,
                building_id: bId,
                room_number: roomNum,
                floor_number: f,
                unit_type: unitType,
                status: 'vacant'
              });
              createdCount += 1;
            }
          }
        }

        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'BUILDING_CREATED',
          resourceType: 'building',
          resourceId: bId,
          summary: `Created ${building.name} (${totalFloors} floors, ${createdCount} flats: ${selectedTypes.join(', ')})`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, building, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const updateBuildingMatch = urlPath.match(/^\/api\/owner\/buildings\/([^/]+)\/update$/);
      if (req.method === 'POST' && updateBuildingMatch) {
        const bId = updateBuildingMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const building = db.buildings.find((b) => b.id === bId);
        if (!building) return sendJson(res, 404, { error: 'Building not found.' });

        if (body.name !== undefined && String(body.name).trim()) {
          building.name = String(body.name).trim();
        }
        if (body.address !== undefined && String(body.address).trim()) {
          building.address = String(body.address).trim();
        }
        if (body.total_floors !== undefined) {
          building.total_floors = Math.min(30, Math.max(1, Number(body.total_floors || building.total_floors)));
        }
        if (body.water_split_rule !== undefined) {
          building.water_split_rule = body.water_split_rule === 'per_head' ? 'per_head' : 'equal_occupied';
        }

        if (Array.isArray(body.room_updates)) {
          for (const upd of body.room_updates) {
            const room = db.rooms.find((r) => r.id === upd.id && r.building_id === bId);
            if (!room) continue;
            if (['1BHK', '2BHK', '3BHK'].includes(upd.unit_type)) {
              room.unit_type = upd.unit_type;
            }
            if (upd.floor_number !== undefined) {
              room.floor_number = Math.min(30, Math.max(1, Number(upd.floor_number || room.floor_number)));
            }
            if (upd.room_number !== undefined && String(upd.room_number).trim()) {
              room.room_number = String(upd.room_number).trim();
            }
          }
        }

        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'BUILDING_UPDATED',
          resourceType: 'building',
          resourceId: bId,
          summary: `Updated building ${building.name} (${building.total_floors} floors)`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, building, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const addRoomMatch = urlPath.match(/^\/api\/owner\/buildings\/([^/]+)\/rooms$/);
      if (req.method === 'POST' && addRoomMatch) {
        const bId = addRoomMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const building = db.buildings.find((b) => b.id === bId);
        if (!building) return sendJson(res, 404, { error: 'Building not found.' });

        const floorNumber = Math.min(30, Math.max(1, Number(body.floor_number || 1)));
        const roomNumber = String(body.room_number || '').trim();
        if (!roomNumber) return sendJson(res, 400, { error: 'Flat / Room number is required.' });
        if (db.rooms.some((r) => r.building_id === bId && r.room_number.toLowerCase() === roomNumber.toLowerCase())) {
          return sendJson(res, 400, { error: `Flat ${roomNumber} already exists in ${building.name}.` });
        }
        const unitType = ['1BHK', '2BHK', '3BHK'].includes(body.unit_type) ? body.unit_type : '1BHK';
        const room = {
          id: `rm_${crypto.randomBytes(4).toString('hex')}`,
          building_id: bId,
          room_number: roomNumber,
          floor_number: floorNumber,
          unit_type: unitType,
          status: 'vacant'
        };
        db.rooms.push(room);
        if (floorNumber > building.total_floors) building.total_floors = floorNumber;
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'FLAT_ADDED',
          resourceType: 'room',
          resourceId: room.id,
          summary: `Added ${unitType} Flat ${roomNumber} (Floor ${floorNumber}) to ${building.name}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, room, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const deleteRoomMatch = urlPath.match(/^\/api\/owner\/rooms\/([^/]+)\/delete$/);
      if (req.method === 'POST' && deleteRoomMatch) {
        const roomId = deleteRoomMatch[1];
        const db = readOwnerDb(session.owner_id);
        const room = db.rooms.find((r) => r.id === roomId);
        if (!room) return sendJson(res, 404, { error: 'Flat not found.' });
        const activeTenancy = db.tenancies.find((t) => t.room_id === roomId && t.status !== 'moved_out');
        if (room.status !== 'vacant' || activeTenancy) {
          return sendJson(res, 400, { error: 'Only vacant flats with no active tenancy can be removed.' });
        }
        db.rooms = db.rooms.filter((r) => r.id !== roomId);
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'FLAT_REMOVED',
          resourceType: 'room',
          resourceId: roomId,
          summary: `Removed vacant flat ${room.room_number} (${room.unit_type})`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      if (req.method === 'POST' && urlPath === '/api/owner/staff') {
        const body = await readBody(req);
        const fullName = String(body.full_name || '').trim();
        const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
        const role = body.role === 'cleaner' ? 'cleaner' : 'watchman';
        if (!fullName) return sendJson(res, 400, { error: 'Staff name is required.' });
        if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit staff mobile number.' });

        const db = readOwnerDb(session.owner_id);
        const building = db.buildings.find((b) => b.id === body.building_id) || db.buildings[0];
        if (!building) return sendJson(res, 400, { error: 'Create a building before assigning staff.' });

        const central = readCentralDb();
        const phoneHmac = hmacBlindIndex(phone);
        let staffUser = central.users.find((u) => u.phone_hmac === phoneHmac);
        if (!staffUser) {
          staffUser = {
            id: `usr_${crypto.randomBytes(4).toString('hex')}`,
            phone_hmac: phoneHmac,
            phone_encrypted: encryptField(phone),
            phone_masked: maskPhone(phone),
            display_name: fullName,
            mpin_hash: null,
            status: 'active'
          };
          central.users.push(staffUser);
        }

        const joinCode = String(crypto.randomInt(1000, 9999));
        let asg = central.user_assignments.find(
          (a) => a.user_id === staffUser.id && a.owner_id === session.owner_id && ['watchman', 'cleaner'].includes(a.role)
        );
        if (asg) {
          asg.role = role;
          asg.building_id = building.id;
          asg.invite_code_hash = hashSecret(joinCode);
          asg.invite_code_plain_hint = joinCode;
          asg.status = 'active';
        } else {
          asg = {
            id: `asg_${crypto.randomBytes(4).toString('hex')}`,
            user_id: staffUser.id,
            owner_id: session.owner_id,
            building_id: building.id,
            room_id: null,
            role,
            is_head_of_family: false,
            invite_code_hash: hashSecret(joinCode),
            invite_code_plain_hint: joinCode,
            status: 'active'
          };
          central.user_assignments.push(asg);
        }
        saveCentralDb(central);

        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'STAFF_ASSIGNED',
          resourceType: 'staff',
          resourceId: staffUser.id,
          summary: `Assigned ${fullName} (${role}) to ${building.name}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, {
          ok: true,
          assignment_id: asg.id,
          staff_join_code: joinCode,
          dashboard: buildOwnerDashboard(session.owner_id, session.user_id)
        });
      }

      if (req.method === 'POST' && urlPath === '/api/owner/reset-member-pin') {
        const body = await readBody(req);
        const targetType = body.target_type === 'staff' ? 'staff' : 'tenancy';
        const targetId = String(body.target_id || '').trim();
        if (!targetId) return sendJson(res, 400, { error: 'Target ID is required.' });

        const joinCode = String(crypto.randomInt(1000, 9999));
        const central = readCentralDb();
        const db = readOwnerDb(session.owner_id);

        if (targetType === 'staff') {
          const asg = central.user_assignments.find(
            (a) => a.id === targetId && a.owner_id === session.owner_id && ['watchman', 'cleaner'].includes(a.role)
          );
          if (!asg) return sendJson(res, 404, { error: 'Staff member not found.' });
          asg.invite_code_hash = hashSecret(joinCode);
          asg.invite_code_plain_hint = joinCode;
          saveCentralDb(central);
          addAudit(db, {
            userId: session.user_id,
            role: 'owner',
            action: 'STAFF_PIN_RESET',
            resourceType: 'staff',
            resourceId: asg.user_id,
            summary: 'Owner reset Watchman/Staff 4-digit Join Code'
          });
          saveOwnerDb(session.owner_id, db);
          return sendJson(res, 200, { ok: true, join_code: joinCode, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
        }

        const tenancy = db.tenancies.find((t) => t.id === targetId && t.status !== 'moved_out');
        if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found.' });
        const asg = central.user_assignments.find(
          (a) => a.user_id === tenancy.head_user_id && a.owner_id === session.owner_id && a.room_id === tenancy.room_id && a.role === 'resident'
        );
        if (asg) {
          asg.invite_code_hash = hashSecret(joinCode);
          saveCentralDb(central);
        }
        tenancy.invite_code_plain_hint = joinCode;
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'RESIDENT_PIN_RESET',
          resourceType: 'tenancy',
          resourceId: tenancy.id,
          summary: `Owner reset 4-digit Join Code for ${tenancy.head_name}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, join_code: joinCode, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const revokeStaffMatch = urlPath.match(/^\/api\/owner\/staff\/([^/]+)\/revoke$/);
      if (req.method === 'POST' && revokeStaffMatch) {
        const asgId = revokeStaffMatch[1];
        const central = readCentralDb();
        const asg = central.user_assignments.find(
          (a) => a.id === asgId && ['watchman', 'cleaner'].includes(a.role)
        );
        if (!asg) return sendJson(res, 404, { error: 'Staff assignment not found.' });
        if (asg.owner_id !== session.owner_id) {
          return sendJson(res, 403, { error: 'Cross-owner staff access denied.' });
        }
        asg.status = 'revoked';
        const nowIso = new Date().toISOString();
        for (const dev of central.trusted_devices) {
          if (dev.user_id === asg.user_id && !dev.revoked_at) {
            dev.revoked_at = nowIso;
          }
        }
        saveCentralDb(central);

        const db = readOwnerDb(session.owner_id);
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'STAFF_REVOKED',
          resourceType: 'staff',
          resourceId: asg.user_id,
          summary: `Revoked ${asg.role} staff assignment (${asgId})`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      if (req.method === 'POST' && urlPath === '/api/owner/extra-charges') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const building = db.buildings.find((b) => b.id === body.building_id) || db.buildings[0];
        if (!building) return sendJson(res, 404, { error: 'Building not found.' });

        const chargeType = body.charge_type === 'tanker_bill' ? 'tanker_bill' : 'extra';
        const billingMonth = String(body.billing_month || getCurrentBillingMonth()).trim();
        const totalAmount = Number(body.total_amount);
        if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
          return sendJson(res, 400, { error: 'Extra charge / tanker bill amount must be > 0.' });
        }

        const splitMode = chargeType === 'tanker_bill'
          ? 'all_flats'
          : (body.split_mode === 'single_flat' ? 'single_flat' : 'all_flats');
        const roomId = splitMode === 'single_flat' ? (body.room_id || null) : null;
        if (splitMode === 'single_flat' && !db.rooms.some((r) => r.id === roomId && r.building_id === building.id)) {
          return sendJson(res, 400, { error: 'Select a valid flat for single-flat extra charge.' });
        }

        const totalFlats = Math.max(db.rooms.filter((r) => r.building_id === building.id).length, 1);
        const perFlatShare = splitMode === 'all_flats' ? Math.round(totalAmount / totalFlats) : totalAmount;
        const title = String(body.title || (chargeType === 'tanker_bill' ? 'Monthly Water Tanker Bill' : 'Common Extra Charge')).trim();

        const entry = {
          id: `xc_${crypto.randomBytes(4).toString('hex')}`,
          building_id: building.id,
          building_name: building.name,
          room_id: roomId,
          billing_month: billingMonth,
          charge_type: chargeType,
          title,
          total_amount: totalAmount,
          split_mode: splitMode,
          total_flats: totalFlats,
          per_flat_share: perFlatShare,
          created_by: session.user_id,
          created_at: new Date().toISOString()
        };
        if (!Array.isArray(db.extra_charges)) db.extra_charges = [];
        db.extra_charges.unshift(entry);
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: chargeType === 'tanker_bill' ? 'TANKER_BILL_ADDED' : 'EXTRA_CHARGE_ADDED',
          resourceType: 'extra_charge',
          resourceId: entry.id,
          summary: `${title} (${billingMonth}): ₹${totalAmount} (${splitMode === 'all_flats' ? `₹${perFlatShare}/flat across ${totalFlats} flats` : 'single flat'})`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, extra_charge: entry, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const deleteExtraMatch = urlPath.match(/^\/api\/owner\/extra-charges\/([^/]+)\/delete$/);
      if (req.method === 'POST' && deleteExtraMatch) {
        const xcId = deleteExtraMatch[1];
        const db = readOwnerDb(session.owner_id);
        const before = (db.extra_charges || []).length;
        db.extra_charges = (db.extra_charges || []).filter((c) => c.id !== xcId);
        if (db.extra_charges.length === before) return sendJson(res, 404, { error: 'Extra charge not found.' });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      if (req.method === 'POST' && urlPath === '/api/owner/onboard-tenant') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const central = readCentralDb();

        const room = db.rooms.find((r) => r.id === body.room_id);
        if (!room) return sendJson(res, 404, { error: 'Room not found.' });
        if (room.status !== 'vacant') {
          return sendJson(res, 400, { error: 'Room is not vacant.' });
        }

        const phone = String(body.head_phone || '').replace(/\D/g, '').slice(-10);
        if (phone.length !== 10) {
          return sendJson(res, 400, { error: 'Enter a valid 10-digit Head of Family mobile number.' });
        }

        const phoneHmac = hmacBlindIndex(phone);
        let residentUser = central.users.find((u) => u.phone_hmac === phoneHmac);
        if (!residentUser) {
          residentUser = {
            id: `usr_${crypto.randomBytes(4).toString('hex')}`,
            phone_hmac: phoneHmac,
            phone_encrypted: encryptField(phone),
            phone_masked: maskPhone(phone),
            display_name: String(body.head_name || 'Resident').trim(),
            mpin_hash: null,
            status: 'active'
          };
          central.users.push(residentUser);
        }

        const joinCode = String(crypto.randomInt(1000, 9999));
        const existingAsg = central.user_assignments.find(
          (a) => a.user_id === residentUser.id && a.owner_id === session.owner_id && a.room_id === room.id
        );
        if (!existingAsg) {
          central.user_assignments.push({
            id: `asg_${crypto.randomBytes(4).toString('hex')}`,
            user_id: residentUser.id,
            owner_id: session.owner_id,
            building_id: room.building_id,
            room_id: room.id,
            role: 'resident',
            is_head_of_family: true,
            invite_code_hash: hashSecret(joinCode),
            status: 'pending_kyc'
          });
        } else {
          existingAsg.invite_code_hash = hashSecret(joinCode);
          existingAsg.status = 'pending_kyc';
        }
        saveCentralDb(central);

        const moveInDate = body.move_in_date || new Date().toISOString().slice(0, 10);
        const lockInMonths = Number(body.lock_in_months ?? 6);
        const lockEnd = new Date(moveInDate);
        lockEnd.setMonth(lockEnd.getMonth() + lockInMonths);

        const rawElecMode = String(body.electricity_mode || 'not_included');
        const elecMode = rawElecMode === 'included_in_rent' || rawElecMode === 'fixed'
          ? (rawElecMode === 'fixed' ? 'fixed' : 'included_in_rent')
          : 'not_included';
        const isMetered = isMeteredElectricity(elecMode);
        const meterNumber = String(body.meter_number || '').trim();
        const openingUnits = Number(body.last_meter_reading ?? body.opening_meter_units ?? 0);
        if (isMetered && !meterNumber) {
          return sendJson(res, 400, { error: 'Meter number is required when electricity is separate (not included in rent).' });
        }

        const tenancyId = `ten_${crypto.randomBytes(4).toString('hex')}`;
        const tenancy = {
          id: tenancyId,
          room_id: room.id,
          head_user_id: residentUser.id,
          head_name: String(body.head_name || residentUser.display_name).trim(),
          head_phone_masked: maskPhone(phone),
          move_in_date: moveInDate,
          rent_cycle_day: Math.min(28, Math.max(1, Number(body.rent_cycle_day || 5))),
          lock_in_months: lockInMonths,
          lock_in_end_date: lockEnd.toISOString().slice(0, 10),
          security_deposit: Number(body.security_deposit || 30000),
          status: 'onboarding',
          invite_code_plain_hint: joinCode,
          owner_facilities: body.owner_facilities || null
        };
        db.tenancies.push(tenancy);

        db.tenancy_terms_versions.push({
          id: `ver_${crypto.randomBytes(4).toString('hex')}`,
          tenancy_id: tenancyId,
          version_num: 1,
          effective_from: moveInDate,
          effective_to: null,
          base_rent: Number(body.base_rent || 15000),
          electricity_mode: elecMode,
          meter_number: isMetered ? meterNumber : '',
          last_meter_reading: isMetered ? openingUnits : 0,
          per_unit_rate: isMetered ? Number(body.per_unit_rate || 8) : 0,
          fixed_electricity_charge: elecMode === 'fixed' ? Number(body.fixed_electricity_charge || 0) : 0,
          monthly_maintenance: Math.max(0, Number(body.monthly_maintenance || 0)),
          watchman_fee_mode: body.watchman_fee_mode === 'extra' ? 'extra' : 'included',
          watchman_fee: Number(body.watchman_fee || 0),
          water_tanker_split_enabled: body.water_tanker_split_enabled !== false,
          pest_control_charge: Number(body.pest_control_charge || 0),
          changed_by: session.user_id,
          change_reason: 'Initial onboarding configuration',
          created_at: new Date().toISOString()
        });

        if (isMetered) {
          db.meter_readings.push({
            id: `mr_${crypto.randomBytes(4).toString('hex')}`,
            tenancy_id: tenancyId,
            room_id: room.id,
            billing_month: moveInDate.slice(0, 7),
            reading_type: 'move_in',
            previous_units: openingUnits,
            current_units: openingUnits,
            photo_label: `Opening Meter ${meterNumber || `#${room.room_number}`} • ${openingUnits} kWh`,
            captured_by_user_id: session.user_id,
            captured_at: new Date().toISOString()
          });
        }

        room.status = 'occupied';
        const building = db.buildings.find((b) => b.id === room.building_id);
        db.notifications_log.unshift({
          id: `ntf_${crypto.randomBytes(4).toString('hex')}`,
          channel: 'whatsapp',
          recipient_masked: maskPhone(phone),
          template: 'TENANT_ONBOARD_INVITE',
          message: `Welcome ${tenancy.head_name}! ${building?.name || 'Building'} Room ${room.room_number} is ready. Login to NivasOS with your mobile + Room Code ${joinCode}.`,
          sent_at: new Date().toISOString()
        });

        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'TENANT_INVITED',
          resourceType: 'tenancy',
          resourceId: tenancyId,
          summary: `Invited ${tenancy.head_name} to Room ${room.room_number} (Code ${joinCode}, Rent ₹${body.base_rent})`
        });

        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, {
          ok: true,
          join_code: joinCode,
          tenancy,
          dashboard: buildOwnerDashboard(session.owner_id, session.user_id)
        });
      }

      const termsMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/terms$/);
      if (req.method === 'POST' && termsMatch) {
        const tenancyId = termsMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.id === tenancyId);
        if (!tenancy) return sendJson(res, 404, { error: 'Tenancy not found.' });

        const effectiveFrom = body.effective_from || new Date().toISOString().slice(0, 10);
        const existingVersions = db.tenancy_terms_versions
          .filter((v) => v.tenancy_id === tenancyId)
          .sort((a, b) => b.version_num - a.version_num);
        const latest = existingVersions[0];
        if (latest) {
          const prevDay = new Date(effectiveFrom);
          prevDay.setDate(prevDay.getDate() - 1);
          latest.effective_to = prevDay.toISOString().slice(0, 10);
        }

        const nextElecMode = body.electricity_mode || latest.electricity_mode;
        const nextMetered = isMeteredElectricity(nextElecMode);
        const newVersion = {
          id: `ver_${crypto.randomBytes(4).toString('hex')}`,
          tenancy_id: tenancyId,
          version_num: (latest?.version_num || 0) + 1,
          effective_from: effectiveFrom,
          effective_to: null,
          base_rent: Number(body.base_rent ?? latest.base_rent),
          electricity_mode: nextElecMode,
          meter_number: nextMetered ? String(body.meter_number ?? latest.meter_number ?? '') : '',
          last_meter_reading: nextMetered ? Number(body.last_meter_reading ?? latest.last_meter_reading ?? 0) : 0,
          per_unit_rate: nextMetered ? Number(body.per_unit_rate ?? latest.per_unit_rate) : 0,
          fixed_electricity_charge: nextElecMode === 'fixed' ? Number(body.fixed_electricity_charge ?? latest.fixed_electricity_charge) : 0,
          monthly_maintenance: Math.max(0, Number(body.monthly_maintenance ?? latest.monthly_maintenance ?? 0)),
          watchman_fee_mode: body.watchman_fee_mode || latest.watchman_fee_mode,
          watchman_fee: Number(body.watchman_fee ?? latest.watchman_fee),
          water_tanker_split_enabled: body.water_tanker_split_enabled ?? latest.water_tanker_split_enabled,
          pest_control_charge: Number(body.pest_control_charge ?? latest.pest_control_charge),
          changed_by: session.user_id,
          change_reason: String(body.change_reason || 'Live owner terms revision').trim(),
          created_at: new Date().toISOString()
        };
        db.tenancy_terms_versions.push(newVersion);

        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'TENANCY_TERMS_VERSIONED',
          resourceType: 'tenancy',
          resourceId: tenancyId,
          summary: `Created terms v${newVersion.version_num} effective ${effectiveFrom} (${newVersion.change_reason})`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, version: newVersion, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const familyMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/family$/);
      if (req.method === 'POST' && familyMatch) {
        const tenancyId = familyMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.id === tenancyId && t.status !== 'moved_out');
        if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found.' });
        if (!String(body.full_name || '').trim()) {
          return sendJson(res, 400, { error: 'Family member full_name is required.' });
        }
        const member = {
          id: `fam_${crypto.randomBytes(4).toString('hex')}`,
          tenancy_id: tenancyId,
          full_name: String(body.full_name || '').trim(),
          relation: String(body.relation || 'Family').trim(),
          phone_encrypted: encryptField(String(body.phone || '')),
          phone_masked: maskPhone(String(body.phone || '0000')),
          effective_from: new Date().toISOString().slice(0, 10)
        };
        db.family_members.push(member);
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'FAMILY_MEMBER_ADDED',
          resourceType: 'tenancy',
          resourceId: tenancyId,
          summary: `Added ${member.full_name} (${member.relation}) effective ${member.effective_from}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, member, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const meterMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/meter-reading$/);
      if (req.method === 'POST' && meterMatch) {
        const tenancyId = meterMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.id === tenancyId);
        if (!tenancy) return sendJson(res, 404, { error: 'Tenancy not found.' });
        const room = db.rooms.find((r) => r.id === tenancy.room_id);
        const billingMonth = body.billing_month || getCurrentBillingMonth();

        const readings = db.meter_readings
          .filter((m) => m.tenancy_id === tenancyId)
          .sort((a, b) => a.captured_at.localeCompare(b.captured_at));
        const previousUnits = readings.length ? readings[readings.length - 1].current_units : 0;
        const currentUnits = Number(body.current_units);
        if (Number.isNaN(currentUnits) || currentUnits < previousUnits) {
          return sendJson(res, 400, { error: `Current units must be >= previous reading (${previousUnits} kWh).` });
        }

        const newReading = {
          id: `mr_${crypto.randomBytes(4).toString('hex')}`,
          tenancy_id: tenancyId,
          room_id: tenancy.room_id,
          billing_month: billingMonth,
          reading_type: 'monthly_cycle',
          previous_units: previousUnits,
          current_units: currentUnits,
          photo_label: `Meter #${room.room_number} • ${currentUnits} kWh (Verified)`,
          captured_by_user_id: session.user_id,
          captured_at: new Date().toISOString()
        };
        db.meter_readings.push(newReading);
        const bill = computeMonthlyBillPreview(db, tenancyId, billingMonth);

        db.notifications_log.unshift({
          id: `ntf_${crypto.randomBytes(4).toString('hex')}`,
          channel: 'whatsapp',
          recipient_masked: tenancy.head_phone_masked,
          template: 'RENT_BILL_GENERATED',
          message: `Room ${room.room_number} ${billingMonth} bill ready: ₹${bill.total_due.toLocaleString('en-IN')} (${bill.units_consumed} kWh × ₹${bill.per_unit_rate} + rent & splits).`,
          sent_at: new Date().toISOString()
        });
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'METER_BILL_TRIGGERED',
          resourceType: 'meter_reading',
          resourceId: newReading.id,
          summary: `Captured ${currentUnits} kWh for Room ${room.room_number}; bill ₹${bill.total_due} dispatched`
        });

        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, reading: newReading, bill, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const payMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/mark-paid$/);
      if (req.method === 'POST' && payMatch) {
        const tenancyId = payMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const billingMonth = body.billing_month || getCurrentBillingMonth();
        const bill = computeMonthlyBillPreview(db, tenancyId, billingMonth);
        if (!bill) return sendJson(res, 404, { error: 'Tenancy not found.' });
        const amount = Number(body.amount ?? (bill.balance_due || bill.total_due));
        if (!Number.isFinite(amount) || amount <= 0) {
          return sendJson(res, 400, { error: 'Nothing due to pay.' });
        }

        const receipt = issueLockedDualReceipt(db, {
          tenancyId,
          billingMonth,
          amount,
          paymentMode: body.payment_mode || 'upi_verified',
          gatewayRef: body.gateway_ref || `UPI/${crypto.randomInt(10000000, 99999999)}`,
          actorUserId: session.user_id
        });
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'LOCKED_RECEIPT_ISSUED',
          resourceType: 'rent_receipt',
          resourceId: receipt.id,
          summary: `Issued locked dual receipt ${receipt.receipt_number} for ₹${amount}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, receipt, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const moveOutMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/move-out$/);
      if (req.method === 'POST' && moveOutMatch) {
        const tenancyId = moveOutMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.id === tenancyId);
        if (!tenancy) return sendJson(res, 404, { error: 'Tenancy not found.' });
        if (tenancy.status === 'moved_out') {
          return sendJson(res, 400, { error: 'Tenancy has already been moved out and settled.' });
        }

        const moveOutDate = body.move_out_date || new Date().toISOString().slice(0, 10);
        const settlement = computeMoveOutSettlement(db, tenancyId, {
          finalUnits: body.final_units,
          fixtureDeductions: body.fixture_deductions || [],
          waiveLockIn: Boolean(body.waive_lock_in),
          moveOutDate
        });

        if (body.confirm_settlement) {
          if (settlement.lock_in_violated && !body.waive_lock_in && !body.apply_penalty) {
            return sendJson(res, 400, { error: 'Lock-in active. Choose either Apply Lock-In Penalty or Owner Mutual Waiver.' });
          }
          tenancy.status = 'moved_out';
          tenancy.move_out_settled_at = new Date().toISOString();
          tenancy.lock_in_waived_by_owner = Boolean(body.waive_lock_in);
          const room = db.rooms.find((r) => r.id === tenancy.room_id);
          if (room) room.status = 'vacant';

          const settlementKey = `${tenancyId}:move_out:settlement`;
          if (!db.ledger_entries.some((e) => e.idempotency_key === settlementKey)) {
            db.ledger_entries.push({
              id: crypto.randomUUID(),
              tenancy_id: tenancyId,
              billing_month: moveOutDate.slice(0, 7),
              entry_type: 'move_out_settlement',
              direction: 'debit',
              amount: settlement.total_deductions,
              description: `Move-out settlement (Deductions ₹${settlement.total_deductions}, Refund ₹${settlement.refundable_deposit})`,
              idempotency_key: settlementKey,
              created_at: new Date().toISOString()
            });
          }

          // Revoke resident room assignment in Central Control-Plane DB
          const central = readCentralDb();
          let centralUpdated = false;
          for (const asg of central.user_assignments) {
            if (
              asg.owner_id === session.owner_id &&
              asg.room_id === tenancy.room_id &&
              asg.role === 'resident' &&
              asg.status !== 'revoked'
            ) {
              asg.status = 'revoked';
              centralUpdated = true;
            }
          }
          if (centralUpdated) {
            saveCentralDb(central);
          }

          addAudit(db, {
            userId: session.user_id,
            role: 'owner',
            action: 'MOVE_OUT_SETTLED',
            resourceType: 'tenancy',
            resourceId: tenancyId,
            summary: `Settled Room ${room?.room_number}; Refund ₹${settlement.refundable_deposit} (Deductions ₹${settlement.total_deductions})`
          });
          saveOwnerDb(session.owner_id, db);
        }

        return sendJson(res, 200, {
          ok: true,
          settlement,
          dashboard: buildOwnerDashboard(session.owner_id, session.user_id)
        });
      }

      const kycRevealMatch = urlPath.match(/^\/api\/owner\/kyc\/([^/]+)\/reveal$/);
      if (req.method === 'POST' && kycRevealMatch) {
        const lock = checkMpinLockout(session.user_id);
        if (lock.locked) {
          return sendJson(res, 429, { error: `Too many failed MPIN attempts. Try again in ${lock.retryAfterSeconds}s.` });
        }

        const kycId = kycRevealMatch[1];
        const body = await readBody(req);
        const central = readCentralDb();
        const user = central.users.find((u) => u.id === session.user_id);
        if (!user?.mpin_hash || !verifySecret(String(body.mpin || ''), user.mpin_hash)) {
          recordMpinFailure(session.user_id);
          return sendJson(res, 401, { error: 'Step-up MPIN verification failed.' });
        }
        clearMpinFailures(session.user_id);

        const db = readOwnerDb(session.owner_id);
        const doc = db.kyc_documents.find((k) => k.id === kycId);
        if (!doc) return sendJson(res, 404, { error: 'KYC document not found.' });

        const decryptedNumber = decryptField(doc.doc_number_encrypted);
        const watermark = `CONFIDENTIAL • Viewed by ${user.display_name} • ${new Date().toISOString()}`;
        const signedToken = signJwt(
          {
            purpose: 'kyc_signed_url',
            owner_id: session.owner_id,
            kyc_id: kycId,
            user_id: session.user_id,
            watermark
          },
          60
        );
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'KYC_UNMASKED_VIEW',
          resourceType: 'kyc_document',
          resourceId: kycId,
          summary: `Owner unlocked ${doc.doc_type.toUpperCase()} for ${doc.member_name} (60s signed view)`
        });
        saveOwnerDb(session.owner_id, db);

        return sendJson(res, 200, {
          ok: true,
          doc_number_decrypted: decryptedNumber,
          watermark,
          expires_in_seconds: 60,
          signed_url: `/api/owner/kyc/${kycId}/document?token=${encodeURIComponent(signedToken)}`
        });
      }

      const kycVerifyMatch = urlPath.match(/^\/api\/owner\/kyc\/([^/]+)\/verify$/);
      if (req.method === 'POST' && kycVerifyMatch) {
        const kycId = kycVerifyMatch[1];
        const db = readOwnerDb(session.owner_id);
        const doc = db.kyc_documents.find((k) => k.id === kycId);
        if (!doc) return sendJson(res, 404, { error: 'KYC document not found.' });
        doc.verified_by_owner_at = new Date().toISOString();
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'KYC_VERIFIED',
          resourceType: 'kyc_document',
          resourceId: kycId,
          summary: `Owner verified ${doc.doc_type.toUpperCase()} for ${doc.member_name}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const noticeMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/notice$/);
      if (req.method === 'POST' && noticeMatch) {
        const tenancyId = noticeMatch[1];
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.id === tenancyId && t.status !== 'moved_out');
        if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found.' });
        const room = db.rooms.find((r) => r.id === tenancy.room_id);
        tenancy.status = 'notice';
        tenancy.move_out_requested_at = new Date().toISOString().slice(0, 10);
        if (room) room.status = 'notice_period';
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'TENANCY_NOTICE_LOGGED',
          resourceType: 'tenancy',
          resourceId: tenancyId,
          summary: `Room ${room?.room_number} placed on move-out notice period`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      if (req.method === 'GET' && urlPath === '/api/owner/ledger/export') {
        const db = readOwnerDb(session.owner_id);
        const monthFilter = searchParams.get('month');
        const entries = monthFilter
          ? db.ledger_entries.filter((e) => e.billing_month === monthFilter)
          : db.ledger_entries;
        const header = ['id', 'tenancy_id', 'billing_month', 'entry_type', 'direction', 'amount_inr', 'description', 'idempotency_key', 'created_at'];
        const rows = entries.map((e) => [
          e.id,
          e.tenancy_id,
          e.billing_month,
          e.entry_type,
          e.direction,
          e.amount,
          e.description,
          e.idempotency_key,
          e.created_at
        ].map(csvEscape).join(','));
        const csv = [header.join(','), ...rows].join('\n');
        return sendCsv(res, `nivas-ledger-${session.owner_id}-${monthFilter || 'all'}.csv`, csv);
      }

      const ticketMatch = urlPath.match(/^\/api\/owner\/tickets\/([^/]+)\/status$/);
      if (req.method === 'POST' && ticketMatch) {
        const ticketId = ticketMatch[1];
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const ticket = db.tickets.find((t) => t.id === ticketId);
        if (!ticket) return sendJson(res, 404, { error: 'Ticket not found.' });
        ticket.status = body.status || 'resolved';
        if (ticket.status === 'resolved' || ticket.status === 'closed') {
          ticket.resolved_at = new Date().toISOString();
        }
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'TICKET_UPDATED',
          resourceType: 'ticket',
          resourceId: ticketId,
          summary: `Ticket "${ticket.title}" marked ${ticket.status}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, ticket, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }

      const deviceMatch = urlPath.match(/^\/api\/owner\/devices\/([^/]+)\/revoke$/);
      if (req.method === 'POST' && deviceMatch) {
        const devId = deviceMatch[1];
        const central = readCentralDb();
        const device = central.trusted_devices.find((d) => d.id === devId);
        if (!device) return sendJson(res, 404, { error: 'Device not found.' });
        const belongsToOwner = central.user_assignments.some(
          (a) => a.owner_id === session.owner_id && a.user_id === device.user_id && a.status !== 'revoked'
        );
        if (!belongsToOwner) {
          return sendJson(res, 403, { error: 'Cross-owner device access denied.' });
        }
        device.revoked_at = new Date().toISOString();
        saveCentralDb(central);
        const db = readOwnerDb(session.owner_id);
        addAudit(db, {
          userId: session.user_id,
          role: 'owner',
          action: 'DEVICE_REVOKED',
          resourceType: 'device',
          resourceId: devId,
          summary: `Revoked access for device ${device.device_label}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
      }
    }

    // ------------------------------------------------------------------
    // 3. RESIDENT APIs
    // ------------------------------------------------------------------
    if (urlPath.startsWith('/api/resident/')) {
      if (session.role !== 'resident') {
        return sendJson(res, 403, { error: 'Resident role required.' });
      }

      if (req.method === 'GET' && urlPath === '/api/resident/dashboard') {
        return sendJson(res, 200, buildResidentDashboard(session));
      }

      if (req.method === 'POST' && urlPath === '/api/resident/onboarding') {
        const body = await readBody(req);
        const central = readCentralDb();
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
        if (!tenancy) return sendJson(res, 404, { error: 'Tenancy invite not found.' });

        const assignment = central.user_assignments.find(
          (a) => a.user_id === session.user_id && a.owner_id === session.owner_id && a.room_id === session.room_id
        );
        if (assignment?.invite_code_hash && body.join_code) {
          if (!verifySecret(String(body.join_code).trim(), assignment.invite_code_hash)) {
            return sendJson(res, 400, { error: '4-digit Room Join Code does not match invite.' });
          }
          assignment.status = 'active';
          saveCentralDb(central);
        }

        if (body.kyc_number && body.kyc_consent) {
          const docType = body.kyc_type || 'aadhaar';
          db.kyc_documents.push({
            id: `kyc_${crypto.randomBytes(4).toString('hex')}`,
            tenancy_id: tenancy.id,
            member_name: tenancy.head_name,
            doc_type: docType,
            doc_number_encrypted: encryptField(String(body.kyc_number)),
            doc_number_masked: maskDocNumber(docType, String(body.kyc_number)),
            s3_object_key: `vault/${session.owner_id}/kyc/${tenancy.id}_${docType}.enc`,
            consent_accepted_at: new Date().toISOString(),
            verified_by_owner_at: null,
            purge_after_date: '2027-12-31'
          });
        }

        if (Array.isArray(body.family_members)) {
          for (const m of body.family_members) {
            if (!m.full_name) continue;
            db.family_members.push({
              id: `fam_${crypto.randomBytes(4).toString('hex')}`,
              tenancy_id: tenancy.id,
              full_name: String(m.full_name).trim(),
              relation: String(m.relation || 'Family').trim(),
              phone_encrypted: encryptField(String(m.phone || '')),
              phone_masked: maskPhone(String(m.phone || '0000')),
              effective_from: new Date().toISOString().slice(0, 10)
            });
          }
        }

        if (body.handover) {
          db.handover_checklists = db.handover_checklists.filter(
            (h) => !(h.tenancy_id === tenancy.id && h.phase === 'move_in')
          );
          const f = body.handover.facilities || {};
          const fansCount = Number(f.fans_count ?? body.handover.fans_count ?? 0);
          const lightsCount = Number(f.lights_count ?? body.handover.bulbs_count ?? 0);
          db.handover_checklists.push({
            id: `ho_${crypto.randomBytes(4).toString('hex')}`,
            tenancy_id: tenancy.id,
            phase: 'move_in',
            bulbs_count: lightsCount,
            fans_count: fansCount,
            hall_paint_color: String(body.handover.hall_paint_color || 'Ivory Mist'),
            paint_condition: String(body.handover.paint_condition || 'Freshly Painted'),
            facilities: {
              color_given_by_owner: Boolean(f.color_given_by_owner),
              pest_control_done: Boolean(f.pest_control_done),
              has_fans: f.has_fans !== false && fansCount > 0,
              fans_count: fansCount,
              has_lights: f.has_lights !== false && lightsCount > 0,
              lights_count: lightsCount,
              ro_filter: Boolean(f.ro_filter),
              geyser: Boolean(f.geyser),
              all_switches_working: Boolean(f.all_switches_working)
            },
            fixtures: [
              { item: 'LED Bulbs / Lights', count: lightsCount, condition: 'Working' },
              { item: 'Ceiling Fans', count: fansCount, condition: 'Working' }
            ],
            resident_signature_present: Boolean(body.handover.signature_data),
            owner_signature_present: true,
            signed_at: new Date().toISOString()
          });
        }

        tenancy.status = 'active';
        addAudit(db, {
          userId: session.user_id,
          role: 'resident',
          action: 'RESIDENT_ONBOARDING_COMPLETED',
          resourceType: 'tenancy',
          resourceId: tenancy.id,
          summary: `${tenancy.head_name} completed KYC + family contacts + co-signed move-in handover`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildResidentDashboard(session) });
      }

      if (req.method === 'POST' && urlPath === '/api/resident/facilities-verify') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
        const room = db.rooms.find((r) => r.id === session.room_id);
        if (!tenancy || !room) return sendJson(res, 404, { error: 'Active flat tenancy not found.' });

        const f = body.facilities || body;
        const fansCount = Math.max(0, Number(f.fans_count ?? 0));
        const lightsCount = Math.max(0, Number(f.lights_count ?? 0));
        const facilities = {
          color_given_by_owner: Boolean(f.color_given_by_owner),
          pest_control_done: Boolean(f.pest_control_done),
          has_fans: Boolean(f.has_fans ?? fansCount > 0),
          fans_count: fansCount,
          has_lights: Boolean(f.has_lights ?? lightsCount > 0),
          lights_count: lightsCount,
          ro_filter: Boolean(f.ro_filter),
          geyser: Boolean(f.geyser),
          all_switches_working: Boolean(f.all_switches_working),
          resident_notes: String(f.resident_notes || '').trim(),
          verified_at: new Date().toISOString()
        };

        let checklist = db.handover_checklists.find((h) => h.tenancy_id === tenancy.id && h.phase === 'move_in');
        if (!checklist) {
          checklist = {
            id: `ho_${crypto.randomBytes(4).toString('hex')}`,
            tenancy_id: tenancy.id,
            phase: 'move_in',
            bulbs_count: lightsCount,
            fans_count: fansCount,
            hall_paint_color: String(body.hall_paint_color || (facilities.color_given_by_owner ? 'Painted by Owner' : 'As-Is')),
            paint_condition: facilities.color_given_by_owner ? 'Color Given by Owner' : 'Existing Paint',
            facilities,
            fixtures: [
              { item: 'Lights', count: lightsCount, condition: facilities.all_switches_working ? 'Working' : 'Check Needed' },
              { item: 'Fans', count: fansCount, condition: 'Working' }
            ],
            resident_signature_present: true,
            owner_signature_present: true,
            signed_at: new Date().toISOString()
          };
          db.handover_checklists.push(checklist);
        } else {
          checklist.bulbs_count = lightsCount;
          checklist.fans_count = fansCount;
          checklist.facilities = facilities;
          checklist.signed_at = new Date().toISOString();
          checklist.resident_signature_present = true;
        }

        if (tenancy.status === 'onboarding') {
          tenancy.status = 'active';
        }
        db.notifications_log.unshift({
          id: `ntf_${crypto.randomBytes(4).toString('hex')}`,
          channel: 'whatsapp',
          recipient_masked: 'Owner Alert',
          template: 'FACILITIES_VERIFIED_BY_RESIDENT',
          message: `Room ${room.room_number} (${tenancy.head_name}) verified Given Facilities by Owner: Color=${facilities.color_given_by_owner ? 'Yes' : 'No'}, PestControl=${facilities.pest_control_done ? 'Yes' : 'No'}, Fans=${fansCount}, Lights=${lightsCount}, RO=${facilities.ro_filter ? 'Yes' : 'No'}, Geyser=${facilities.geyser ? 'Yes' : 'No'}, Switches=${facilities.all_switches_working ? 'OK' : 'Issue'}.`,
          sent_at: new Date().toISOString()
        });
        addAudit(db, {
          userId: session.user_id,
          role: 'resident',
          action: 'FACILITIES_VERIFIED_SUBMITTED',
          resourceType: 'handover_checklist',
          resourceId: checklist.id,
          summary: `Room ${room.room_number} resident verified & submitted Given Facilities by Owner`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, checklist, dashboard: buildResidentDashboard(session) });
      }

      if (req.method === 'POST' && urlPath === '/api/resident/pay') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
        if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found.' });
        const billingMonth = body.billing_month || getCurrentBillingMonth();
        const bill = computeMonthlyBillPreview(db, tenancy.id, billingMonth);
        const amount = bill.balance_due || bill.total_due;
        if (amount <= 0) return sendJson(res, 400, { error: 'Rent already paid for this cycle.' });

        const receipt = issueLockedDualReceipt(db, {
          tenancyId: tenancy.id,
          billingMonth,
          amount,
          paymentMode: 'upi_gateway',
          gatewayRef: `UPI/${crypto.randomInt(10000000, 99999999)}`,
          actorUserId: session.user_id
        });
        addAudit(db, {
          userId: session.user_id,
          role: 'resident',
          action: 'UPI_RENT_PAID',
          resourceType: 'rent_receipt',
          resourceId: receipt.id,
          summary: `Resident paid ₹${amount}; locked dual receipt ${receipt.receipt_number} generated`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, receipt, dashboard: buildResidentDashboard(session) });
      }

      if (req.method === 'POST' && urlPath === '/api/resident/tickets') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
        const room = db.rooms.find((r) => r.id === session.room_id);
        if (!tenancy || !room) return sendJson(res, 404, { error: 'Room not found.' });

        const ticket = {
          id: `tkt_${crypto.randomBytes(4).toString('hex')}`,
          building_id: room.building_id,
          room_id: room.id,
          room_number: room.room_number,
          tenancy_id: tenancy.id,
          resident_name: tenancy.head_name,
          category: body.category || 'electrical',
          title: String(body.title || '').trim() || 'Maintenance Issue',
          description: String(body.description || '').trim(),
          priority: body.priority || 'medium',
          status: 'open',
          created_at: new Date().toISOString()
        };
        db.tickets.unshift(ticket);
        addAudit(db, {
          userId: session.user_id,
          role: 'resident',
          action: 'TICKET_RAISED',
          resourceType: 'ticket',
          resourceId: ticket.id,
          summary: `Room ${room.room_number} raised ${ticket.category} ticket: ${ticket.title}`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, ticket, dashboard: buildResidentDashboard(session) });
      }

      if (req.method === 'POST' && urlPath === '/api/resident/rate-staff') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
        const room = db.rooms.find((r) => r.id === session.room_id);
        const currentMonth = getCurrentBillingMonth();
        const stars = Math.min(5, Math.max(1, Number(body.stars || 5)));

        db.staff_ratings = db.staff_ratings.filter(
          (r) => !(r.tenancy_id === tenancy.id && r.rating_month === currentMonth)
        );
        db.staff_ratings.unshift({
          id: `sr_${crypto.randomBytes(4).toString('hex')}`,
          building_id: room.building_id,
          tenancy_id: tenancy.id,
          room_number: room.room_number,
          staff_user_id: 'usr_staff_ramesh',
          rating_month: currentMonth,
          stars,
          comment: String(body.comment || '').trim(),
          created_at: new Date().toISOString()
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 200, { ok: true, dashboard: buildResidentDashboard(session) });
      }

      if (req.method === 'POST' && urlPath === '/api/resident/family') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
        if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found.' });
        const fullName = String(body.full_name || '').trim();
        if (!fullName) return sendJson(res, 400, { error: 'Family member name is required.' });
        const member = {
          id: `fam_${crypto.randomBytes(4).toString('hex')}`,
          tenancy_id: tenancy.id,
          full_name: fullName,
          relation: String(body.relation || 'Family').trim(),
          phone_encrypted: encryptField(String(body.phone || '')),
          phone_masked: maskPhone(String(body.phone || '0000')),
          effective_from: new Date().toISOString().slice(0, 10)
        };
        db.family_members.push(member);
        addAudit(db, {
          userId: session.user_id,
          role: 'resident',
          action: 'FAMILY_MEMBER_ADDED',
          resourceType: 'tenancy',
          resourceId: tenancy.id,
          summary: `Resident added family contact ${member.full_name} (${member.relation})`
        });
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, member, dashboard: buildResidentDashboard(session) });
      }
    }

    // ------------------------------------------------------------------
    // 4. WATCHMAN / CLEANING STAFF APIs
    // ------------------------------------------------------------------
    if (urlPath.startsWith('/api/watchman/')) {
      if (!['watchman', 'cleaner', 'owner'].includes(session.role)) {
        return sendJson(res, 403, { error: 'Staff role required.' });
      }

      if (req.method === 'GET' && urlPath === '/api/watchman/dashboard') {
        return sendJson(res, 200, buildWatchmanDashboard(session));
      }

      if (req.method === 'POST' && urlPath === '/api/watchman/log') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const building = db.buildings.find((b) => b.id === (body.building_id || session.building_id)) || db.buildings[0];

        const log = {
          id: `wl_${crypto.randomBytes(4).toString('hex')}`,
          building_id: building.id,
          staff_user_id: session.user_id,
          staff_name: session.display_name,
          log_type: body.log_type || 'gate_check',
          notes: String(body.notes || '').trim() || 'Completed inspection',
          tanker_cost: body.log_type === 'tanker_arrival' ? Number(body.tanker_cost || 1800) : 0,
          qr_checkpoint_code: body.qr_checkpoint_code || `QR-${building.name.slice(0, 3).toUpperCase()}-VERIFIED`,
          captured_offline_at: body.captured_offline_at || new Date().toISOString(),
          synced_at: new Date().toISOString()
        };
        db.watchman_daily_logs.unshift(log);

        if (log.log_type === 'water_tank_clean') {
          building.last_tank_clean_date = log.captured_offline_at.slice(0, 10);
        } else if (log.log_type === 'water_filter_service') {
          building.last_filter_service_date = log.captured_offline_at.slice(0, 10);
        }

        addAudit(db, {
          userId: session.user_id,
          role: session.role,
          action: 'WATCHMAN_LOG_SYNCED',
          resourceType: 'watchman_log',
          resourceId: log.id,
          summary: `${session.display_name} logged ${log.log_type}${log.tanker_cost ? ` (₹${log.tanker_cost} auto-split)` : ''}`
        });

        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, log, dashboard: buildWatchmanDashboard(session) });
      }

      if (req.method === 'POST' && urlPath === '/api/watchman/meter-reading') {
        const body = await readBody(req);
        const db = readOwnerDb(session.owner_id);
        const room = db.rooms.find((r) => r.id === body.room_id);
        const tenancy = db.tenancies.find((t) => t.room_id === body.room_id && t.status !== 'moved_out');
        if (!room || !tenancy) return sendJson(res, 404, { error: 'Active room tenancy not found.' });

        const readings = db.meter_readings
          .filter((m) => m.tenancy_id === tenancy.id)
          .sort((a, b) => a.captured_at.localeCompare(b.captured_at));
        const previousUnits = readings.length ? readings[readings.length - 1].current_units : 0;
        const currentUnits = Number(body.current_units);
        if (Number.isNaN(currentUnits) || currentUnits < previousUnits) {
          return sendJson(res, 400, { error: `Meter reading cannot be lower than ${previousUnits} kWh.` });
        }

        const reading = {
          id: `mr_${crypto.randomBytes(4).toString('hex')}`,
          tenancy_id: tenancy.id,
          room_id: room.id,
          billing_month: body.billing_month || getCurrentBillingMonth(),
          reading_type: 'monthly_cycle',
          previous_units: previousUnits,
          current_units: currentUnits,
          photo_label: `Staff Camera • Room ${room.room_number} • ${currentUnits} kWh`,
          captured_by_user_id: session.user_id,
          captured_at: new Date().toISOString()
        };
        db.meter_readings.push(reading);
        saveOwnerDb(session.owner_id, db);
        return sendJson(res, 201, { ok: true, reading, dashboard: buildWatchmanDashboard(session) });
      }
    }

    // ------------------------------------------------------------------
    // 5. DUAL PDF RECEIPT DOWNLOAD (Owner or Matching Resident)
    // ------------------------------------------------------------------
    const receiptPdfMatch = urlPath.match(/^\/api\/receipts\/([^/]+)\/pdf$/);
    if (req.method === 'GET' && receiptPdfMatch) {
      const receiptId = receiptPdfMatch[1];
      if (session.role === 'owner' && !session.mpin_verified) {
        return sendJson(res, 403, { error: 'Owner MPIN verification required.' });
      }
      if (!['owner', 'resident'].includes(session.role)) {
        return sendJson(res, 403, { error: 'Receipt PDF access denied for this role.' });
      }

      const db = readOwnerDb(session.owner_id);
      const receipt = db.rent_receipts.find((r) => r.id === receiptId);
      if (!receipt) return sendJson(res, 404, { error: 'Receipt not found.' });

      if (session.role === 'resident') {
        const tenancy = db.tenancies.find((t) => t.id === receipt.tenancy_id);
        const ownsTenancy = tenancy && (tenancy.room_id === session.room_id || tenancy.head_user_id === session.user_id);
        if (!ownsTenancy) {
          return sendJson(res, 403, { error: 'Cross-tenant receipt access denied.' });
        }
      }

      const pdfBuf = generateDualReceiptPdf(receipt);
      return sendPdf(res, `${receipt.receipt_number}.pdf`, pdfBuf);
    }

    const receiptVerifyMatch = urlPath.match(/^\/api\/receipts\/([^/]+)\/verify$/);
    if (req.method === 'GET' && receiptVerifyMatch) {
      const receiptId = receiptVerifyMatch[1];
      if (!['owner', 'resident'].includes(session.role)) {
        return sendJson(res, 403, { error: 'Receipt access denied for this role.' });
      }
      const db = readOwnerDb(session.owner_id);
      const receipt = db.rent_receipts.find((r) => r.id === receiptId);
      if (!receipt) return sendJson(res, 404, { error: 'Receipt not found.' });
      if (session.role === 'resident') {
        const tenancy = db.tenancies.find((t) => t.id === receipt.tenancy_id);
        const ownsTenancy = tenancy && (tenancy.room_id === session.room_id || tenancy.head_user_id === session.user_id);
        if (!ownsTenancy) return sendJson(res, 403, { error: 'Cross-tenant receipt access denied.' });
      }
      return sendJson(res, 200, {
        ok: true,
        integrity_valid: verifyReceiptIntegrity(receipt),
        receipt_number: receipt.receipt_number,
        payload_sha256: receipt.payload_sha256,
        locked: Boolean(receipt.locked)
      });
    }

    return sendJson(res, 404, { error: 'API route not found.' });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || 'Internal server error.' });
  }
}

function serveStatic(res, urlPath) {
  let cleanPath = urlPath === '/' ? '/index.html' : urlPath;
  cleanPath = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, cleanPath);

  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'"
  });
  fs.createReadStream(filePath).pipe(res);
}

export function createAppServer() {
  initStorage();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      return handleApi(req, res, url.pathname, url.searchParams);
    }
    return serveStatic(res, url.pathname);
  });
}

function runAutomatedRentCycleSweep() {
  try {
    const central = readCentralDb();
    for (const reg of central.owners_registry) {
      const db = readOwnerDb(reg.owner_id);
      const result = runIdempotentRentCycle(db);
      if (result.processed_count > 0) {
        saveOwnerDb(reg.owner_id, db);
      }
    }
  } catch (err) {
    console.error('Automated rent cycle sweep error:', err.message);
  }
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  if (isProductionMode() && hasDefaultDevSecrets()) {
    const msg = 'SECURITY WARNING: Running in production mode with fallback dev secrets. Configure NIVAS_MASTER_KEY, NIVAS_HMAC_KEY, NIVAS_JWT_SECRET, and NIVAS_WEBHOOK_SECRET in .env.';
    if (process.env.NIVAS_STRICT_SECRETS === 'true') {
      console.error(msg);
      process.exit(1);
    }
    console.warn(msg);
  }

  const server = createAppServer();
  runAutomatedRentCycleSweep();
  const cycleTimer = setInterval(runAutomatedRentCycleSweep, 6 * 60 * 60 * 1000);
  cycleTimer.unref();

  server.listen(PORT, HOST, () => {
    console.log(`NivasOS server running at http://${HOST}:${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`Received ${signal}, shutting down NivasOS gracefully...`);
    clearInterval(cycleTimer);
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
