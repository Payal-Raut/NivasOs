/**
 * NivasOS Resident Routes
 * ---------------------------------------------------------------------------
 * Allows a linked Resident (linked via Operator or Owner) to view rent,
 * pay bills, verify Given Facilities (including camera photo captures), submit
 * KYC, raise complaints, rate building security staff, and manage family info.
 */
import crypto from 'node:crypto';
import {
  encryptField,
  maskDocNumber,
  maskPhone,
  verifySecret
} from '../crypto.mjs';
import { readCentralDb, readOwnerDb, saveCentralDb, saveOwnerDb } from '../db-router.mjs';
import { computeMonthlyBillPreview, issueLockedDualReceipt } from '../billing.mjs';
import { buildResidentDashboard } from '../dashboards.mjs';
import { saveImageDataUrl } from '../media.mjs';
import {
  addAudit,
  getCurrentBillingMonth,
  readBody,
  sendJson
} from '../http-utils.mjs';

export async function handleResidentRoutes(req, res, urlPath, session) {
  if (!urlPath.startsWith('/api/resident/')) return false;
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
      db.handover_checklists = db.handover_checklists.filter((h) => !(h.tenancy_id === tenancy.id && h.phase === 'move_in'));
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
        photos: [],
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
      summary: `${tenancy.head_name} completed KYC + move-in handover`
    });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, dashboard: buildResidentDashboard(session) });
  }

  // Verify Given Facilities checklist + optional camera photo captures stored on media vault
  if (req.method === 'POST' && urlPath === '/api/resident/facilities-verify') {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
    const room = db.rooms.find((r) => r.id === session.room_id);
    if (!tenancy || !room) return sendJson(res, 404, { error: 'Active flat tenancy not found.' });

    const uploadedPhotos = [];
    if (body.photo_data_url) {
      const saved = saveImageDataUrl({ ownerId: session.owner_id, category: `resident_fac_${room.room_number}`, dataUrl: body.photo_data_url });
      uploadedPhotos.push(saved.url);
    }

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
        photos: uploadedPhotos,
        resident_signature_present: true,
        owner_signature_present: true,
        signed_at: new Date().toISOString()
      };
      db.handover_checklists.push(checklist);
    } else {
      checklist.bulbs_count = lightsCount;
      checklist.fans_count = fansCount;
      checklist.facilities = facilities;
      checklist.photos = [...uploadedPhotos, ...(checklist.photos || [])].slice(0, 6);
      checklist.signed_at = new Date().toISOString();
      checklist.resident_signature_present = true;
    }

    if (tenancy.status === 'onboarding') tenancy.status = 'active';
    db.notifications_log.unshift({
      id: `ntf_${crypto.randomBytes(4).toString('hex')}`,
      channel: 'whatsapp',
      recipient_masked: 'Owner Alert',
      template: 'FACILITIES_VERIFIED_BY_RESIDENT',
      message: `Room ${room.room_number} (${tenancy.head_name}) verified Given Facilities.`,
      sent_at: new Date().toISOString()
    });
    addAudit(db, {
      userId: session.user_id,
      role: 'resident',
      action: 'FACILITIES_VERIFIED_SUBMITTED',
      resourceType: 'handover_checklist',
      resourceId: checklist.id,
      summary: `Room ${room.room_number} resident verified & submitted Given Facilities`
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
      paymentMode: 'upi_intent',
      gatewayRef: `UPI/${crypto.randomInt(10000000, 99999999)}`,
      actorUserId: session.user_id
    });
    addAudit(db, {
      userId: session.user_id,
      role: 'resident',
      action: 'RESIDENT_RENT_PAID',
      resourceType: 'rent_receipt',
      resourceId: receipt.id,
      summary: `${tenancy.head_name} paid ₹${amount}; receipt ${receipt.receipt_number} issued`
    });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, receipt, dashboard: buildResidentDashboard(session) });
  }

  if (req.method === 'POST' && urlPath === '/api/resident/tickets') {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
    const room = db.rooms.find((r) => r.id === session.room_id);
    if (!tenancy || !room) return sendJson(res, 404, { error: 'Active tenancy not found.' });

    let photoKey = null;
    if (body.photo_data_url) {
      photoKey = saveImageDataUrl({ ownerId: session.owner_id, category: `ticket_${room.room_number}`, dataUrl: body.photo_data_url }).url;
    }

    const ticket = {
      id: `tkt_${crypto.randomBytes(4).toString('hex')}`,
      building_id: room.building_id,
      room_id: room.id,
      room_number: room.room_number,
      tenancy_id: tenancy.id,
      resident_name: tenancy.head_name,
      category: body.category || 'electrical',
      title: String(body.title || 'Maintenance request').trim(),
      description: String(body.description || '').trim(),
      priority: body.priority || 'medium',
      photo_key: photoKey,
      status: 'open',
      created_at: new Date().toISOString()
    };
    db.tickets.unshift(ticket);
    addAudit(db, {
      userId: session.user_id,
      role: 'resident',
      action: 'TICKET_CREATED',
      resourceType: 'ticket',
      resourceId: ticket.id,
      summary: `Room ${room.room_number} raised "${ticket.title}"`
    });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 201, { ok: true, ticket, dashboard: buildResidentDashboard(session) });
  }

  if (req.method === 'POST' && urlPath === '/api/resident/rate-staff') {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
    const room = db.rooms.find((r) => r.id === session.room_id);
    if (!tenancy || !room) return sendJson(res, 404, { error: 'Active tenancy not found.' });

    const month = body.rating_month || getCurrentBillingMonth();
    const stars = Math.min(5, Math.max(1, Number(body.stars || 5)));
    db.staff_ratings = db.staff_ratings.filter((r) => !(r.tenancy_id === tenancy.id && r.rating_month === month));
    const rating = {
      id: `sr_${crypto.randomBytes(4).toString('hex')}`,
      building_id: room.building_id,
      tenancy_id: tenancy.id,
      room_number: room.room_number,
      staff_user_id: 'usr_staff_ramesh',
      rating_month: month,
      stars,
      comment: String(body.comment || '').trim(),
      created_at: new Date().toISOString()
    };
    db.staff_ratings.push(rating);
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, rating, dashboard: buildResidentDashboard(session) });
  }

  if (req.method === 'POST' && urlPath === '/api/resident/family') {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const tenancy = db.tenancies.find((t) => t.room_id === session.room_id && t.status !== 'moved_out');
    if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found.' });
    const member = {
      id: `fam_${crypto.randomBytes(4).toString('hex')}`,
      tenancy_id: tenancy.id,
      full_name: String(body.full_name || '').trim(),
      relation: String(body.relation || 'Family').trim(),
      phone_encrypted: encryptField(String(body.phone || '')),
      phone_masked: maskPhone(String(body.phone || '')),
      effective_from: new Date().toISOString().slice(0, 10)
    };
    db.family_members.push(member);
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 201, { ok: true, member, dashboard: buildResidentDashboard(session) });
  }

  return sendJson(res, 404, { error: 'Resident API route not found.' });
}
