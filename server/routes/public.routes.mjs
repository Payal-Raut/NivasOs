/**
 * NivasOS Public, Media, AI & Receipt Routes
 * ---------------------------------------------------------------------------
 * Handles unauthenticated & shared endpoints:
 *   - GET  /api/health
 *   - GET  /api/public/flats        (Flat search with Google Maps lat/long & Operator contact)
 *   - POST /api/public/inquiries    (Sends enquiry directly to Operator, NOT Owner)
 *   - GET  /api/public/verify-receipt/:num
 *   - POST /api/webhooks/payment
 *   - GET  /api/media/:file         (Serves uploaded flat/inspection photos)
 *   - POST /api/media/upload        (Uploads photo for Operator/Owner/Resident)
 *   - POST /api/ai/extract-meter    (AI extracts meter kWh numbers from captured photo)
 *   - GET  /api/owner/kyc/:id/document
 *   - GET  /api/receipts/:id/pdf & /verify
 */
import crypto from 'node:crypto';
import {
  decryptField,
  encryptField,
  maskPhone,
  verifyJwt,
  verifyWebhookSignature
} from '../crypto.mjs';
import {
  OPERATOR_PUBLIC_CONTACT,
  readCentralDb,
  readOwnerDb,
  saveCentralDb,
  saveOwnerDb
} from '../db-router.mjs';
import { issueLockedDualReceipt, verifyReceiptIntegrity } from '../billing.mjs';
import { generateDualReceiptPdf, generateWatermarkedKycPdf } from '../pdf.mjs';
import { buildPublicListings } from '../dashboards.mjs';
import { readUploadedMedia, saveImageDataUrl } from '../media.mjs';
import { extractMeterReadingFromPhoto } from '../ai-meter.mjs';
import {
  addAudit,
  getAuthSession,
  getCurrentBillingMonth,
  isProductionMode,
  readBody,
  readRawBody,
  sendJson,
  sendPdf
} from '../http-utils.mjs';

export async function handlePublicRoutes(req, res, urlPath, searchParams) {
  if (req.method === 'GET' && urlPath === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      status: 'healthy',
      env: isProductionMode() ? 'production' : 'development',
      storage: 'isolated_sqlite',
      uptime_seconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  }

  // Public Flat Search (before login OR for Residents relocating to another flat)
  if (req.method === 'GET' && urlPath === '/api/public/flats') {
    const data = buildPublicListings({
      q: searchParams.get('q') || '',
      unit_type: searchParams.get('unit_type') || 'all',
      amenity: searchParams.get('amenity') || '',
      max_road_km: searchParams.get('max_road_km') || '',
      include_notice: searchParams.get('include_notice') !== 'false'
    });
    return sendJson(res, 200, data);
  }

  // Customer -> Operator enquiry (Owner phone is never exposed to Customer)
  if (req.method === 'POST' && urlPath === '/api/public/inquiries') {
    const body = await readBody(req);
    const phone = String(body.customer_phone || '').replace(/\D/g, '').slice(-10);
    const customerName = String(body.customer_name || '').trim();
    const roomId = String(body.room_id || '').trim();
    const ownerId = String(body.owner_id || '').trim();

    if (!customerName) return sendJson(res, 400, { error: 'Please enter your name.' });
    if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit mobile number.' });
    if (!roomId || !ownerId) return sendJson(res, 400, { error: 'Select a flat before sending inquiry.' });

    const ownerDb = readOwnerDb(ownerId);
    const room = ownerDb.rooms.find((r) => r.id === roomId);
    if (!room) return sendJson(res, 404, { error: 'Selected flat not found.' });

    const nowIso = new Date().toISOString();
    const central = readCentralDb();
    const inquiry = {
      id: `inq_${crypto.randomBytes(4).toString('hex')}`,
      owner_id: ownerId,
      building_id: room.building_id,
      room_id: room.id,
      room_number: room.room_number,
      customer_name: customerName,
      customer_phone_encrypted: encryptField(phone),
      customer_phone_masked: maskPhone(phone),
      message: String(body.message || 'Interested in visiting this flat.').trim(),
      preferred_move_in: String(body.preferred_move_in || '').trim(),
      status: 'new',
      operator_notes: '',
      linked_tenancy_id: null,
      created_at: nowIso,
      updated_at: nowIso
    };
    central.property_inquiries.unshift(inquiry);
    saveCentralDb(central);

    return sendJson(res, 201, {
      ok: true,
      inquiry_id: inquiry.id,
      operator_contact: OPERATOR_PUBLIC_CONTACT,
      message: `Enquiry sent to Operator (${OPERATOR_PUBLIC_CONTACT.phone}). Our Operator will coordinate with the flat Owner and contact you.`
    });
  }

  // Public SHA-256 Receipt Authenticity Check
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
            room_number: rcpt.room_number,
            billing_month: rcpt.billing_month,
            total_paid: rcpt.total_paid,
            issued_at: rcpt.issued_at,
            payload_sha256: rcpt.payload_sha256
          });
        }
      } catch {
        // Skip unreadable tenant DB
      }
    }
    return sendJson(res, 404, { ok: false, error: 'Receipt number not found.' });
  }

  // Serve saved property/flat/meter/facility photos (local S3-ready store)
  const mediaGetMatch = urlPath.match(/^\/api\/media\/([^/]+)$/);
  if (req.method === 'GET' && mediaGetMatch && mediaGetMatch[1] !== 'upload') {
    const file = readUploadedMedia(decodeURIComponent(mediaGetMatch[1]));
    if (!file) return sendJson(res, 404, { error: 'Image not found.' });
    res.writeHead(200, {
      'Content-Type': file.mime,
      'Content-Length': file.buffer.length,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(file.buffer);
    return true;
  }

  // Authenticated photo upload (used by Operator for listings & Resident for captures)
  if (req.method === 'POST' && urlPath === '/api/media/upload') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 401, { error: 'Authentication required to upload media.' });
    const body = await readBody(req);
    const saved = saveImageDataUrl({
      ownerId: body.owner_id || session.owner_id || 'shared',
      category: body.category || 'flat',
      dataUrl: body.data_url
    });
    return sendJson(res, 201, { ok: true, ...saved });
  }

  // AI Camera Photo -> Number Extraction for Electric Meters (Owner & Watchman)
  if (req.method === 'POST' && urlPath === '/api/ai/extract-meter') {
    const session = getAuthSession(req);
    if (!session || !['owner', 'watchman', 'cleaner'].includes(session.role)) {
      return sendJson(res, 403, { error: 'Owner or Watchman access required for AI meter scan.' });
    }
    const body = await readBody(req);
    const result = await extractMeterReadingFromPhoto({
      imageDataUrl: body.image_data_url,
      previousUnits: Number(body.previous_units || 0),
      fileName: body.file_name || ''
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && urlPath === '/api/webhooks/payment') {
    const raw = await readRawBody(req);
    if (!verifyWebhookSignature(raw, req.headers['x-nivas-signature'])) {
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
    if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found for webhook.' });

    const existing = db.rent_receipts.find((r) => r.gateway_ref === gatewayRef);
    if (existing) return sendJson(res, 200, { ok: true, idempotent_replay: true, receipt: existing });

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
    const claims = verifyJwt(searchParams.get('token') || '');
    if (!claims || claims.purpose !== 'kyc_signed_url' || claims.kyc_id !== kycId) {
      return sendJson(res, 401, { error: 'Signed KYC URL expired or invalid.' });
    }
    const db = readOwnerDb(claims.owner_id);
    const doc = db.kyc_documents.find((k) => k.id === kycId);
    if (!doc) return sendJson(res, 404, { error: 'KYC document not found.' });
    const pdfBuf = generateWatermarkedKycPdf(doc, decryptField(doc.doc_number_encrypted), claims.watermark);
    return sendPdf(res, `KYC-${doc.doc_type}-${kycId}.pdf`, pdfBuf);
  }

  return false;
}

/** Handles `/api/receipts/:id/*` (shared securely between Owner and matching Resident). */
export async function handleReceiptRoutes(req, res, urlPath, session) {
  const receiptPdfMatch = urlPath.match(/^\/api\/receipts\/([^/]+)\/pdf$/);
  if (req.method === 'GET' && receiptPdfMatch) {
    if (session.role === 'owner' && !session.mpin_verified) {
      return sendJson(res, 403, { error: 'Owner MPIN verification required.' });
    }
    if (!['owner', 'resident'].includes(session.role)) {
      return sendJson(res, 403, { error: 'Receipt PDF access denied for this role.' });
    }

    const db = readOwnerDb(session.owner_id);
    const receipt = db.rent_receipts.find((r) => r.id === receiptPdfMatch[1]);
    if (!receipt) return sendJson(res, 404, { error: 'Receipt not found.' });

    if (session.role === 'resident') {
      const tenancy = db.tenancies.find((t) => t.id === receipt.tenancy_id);
      const ownsTenancy = tenancy && (tenancy.room_id === session.room_id || tenancy.head_user_id === session.user_id);
      if (!ownsTenancy) return sendJson(res, 403, { error: 'Cross-tenant receipt access denied.' });
    }
    return sendPdf(res, `${receipt.receipt_number}.pdf`, generateDualReceiptPdf(receipt));
  }

  const receiptVerifyMatch = urlPath.match(/^\/api\/receipts\/([^/]+)\/verify$/);
  if (req.method === 'GET' && receiptVerifyMatch) {
    if (!['owner', 'resident'].includes(session.role)) {
      return sendJson(res, 403, { error: 'Receipt access denied for this role.' });
    }
    const db = readOwnerDb(session.owner_id);
    const receipt = db.rent_receipts.find((r) => r.id === receiptVerifyMatch[1]);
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

  return false;
}
