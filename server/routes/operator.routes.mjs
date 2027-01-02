/**
 * NivasOS Operator Routes (System Middleman & Property Onboarding)
 * ---------------------------------------------------------------------------
 * Operator handles all heavy setup and customer coordination so Owners don't
 * have to enter complex location/listing fields themselves:
 *   - Onboard Owner & provision isolated SQLite DB
 *   - Add/update Buildings & Flats (photos, amenities, exact lat/long, nearby landmarks)
 *   - Manage public customer inquiries (Customer -> Operator -> Owner)
 *   - Link finalized Resident mobile number to a vacant Flat & Owner
 *
 * FINANCIAL PRIVACY RULE: Operator NEVER views or modifies Owner-Resident
 * rent amounts, ledgers, receipts, deposit settlements, or decrypted KYC docs.
 */
import crypto from 'node:crypto';
import {
  encryptField,
  hashSecret,
  hmacBlindIndex,
  maskPhone
} from '../crypto.mjs';
import {
  provisionNewOwnerDb,
  readCentralDb,
  readOwnerDb,
  saveCentralDb,
  saveOwnerDb
} from '../db-router.mjs';
import { buildOperatorDashboard } from '../dashboards.mjs';
import { saveImageDataUrl } from '../media.mjs';
import { addAudit, readBody, sendJson } from '../http-utils.mjs';

export async function handleOperatorRoutes(req, res, urlPath, session) {
  if (!urlPath.startsWith('/api/operator/')) return false;
  if (session.role !== 'operator') {
    return sendJson(res, 403, { error: 'Operator role required for this endpoint.' });
  }

  if (req.method === 'GET' && urlPath === '/api/operator/dashboard') {
    return sendJson(res, 200, buildOperatorDashboard(session.user_id));
  }

  // Onboard a new Property Owner (sets up isolated SQLite DB & login PIN)
  if (req.method === 'POST' && urlPath === '/api/operator/onboard-owner') {
    const body = await readBody(req);
    const phone = String(body.phone || '').replace(/\D/g, '').slice(-10);
    const displayName = String(body.display_name || '').trim();
    const businessName = String(body.business_name || '').trim();
    const pin = String(body.pin || crypto.randomInt(100000, 999999)).trim();

    if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit Owner mobile number.' });
    if (!displayName || !businessName) return sendJson(res, 400, { error: 'Owner name and property name are required.' });

    const central = readCentralDb();
    const phoneHmac = hmacBlindIndex(phone);
    if (central.users.some((u) => u.phone_hmac === phoneHmac)) {
      return sendJson(res, 409, { error: 'An account with this mobile number already exists.' });
    }

    const user = {
      id: `usr_${crypto.randomBytes(4).toString('hex')}`,
      phone_hmac: phoneHmac,
      phone_encrypted: encryptField(phone),
      phone_masked: maskPhone(phone),
      display_name: displayName,
      password_hash: hashSecret(pin),
      mpin_hash: /^\d{6}$/.test(pin) ? hashSecret(pin) : null,
      status: 'active'
    };
    central.users.push(user);
    saveCentralDb(central);

    const reg = provisionNewOwnerDb({ userId: user.id, businessName });
    return sendJson(res, 201, {
      ok: true,
      owner: reg,
      owner_pin_hint: pin,
      dashboard: buildOperatorDashboard(session.user_id)
    });
  }

  // Operator creates a Building with Location (lat/long), Amenities & Nearby Distances
  if (req.method === 'POST' && urlPath === '/api/operator/buildings') {
    const body = await readBody(req);
    const ownerId = String(body.owner_id || '').trim();
    if (!ownerId) return sendJson(res, 400, { error: 'Select an Owner first.' });

    const db = readOwnerDb(ownerId);
    const bId = `bld_${crypto.randomBytes(4).toString('hex')}`;
    const totalFloors = Math.min(20, Math.max(1, Number(body.total_floors || 2)));
    const flatsPerFloor = Math.min(12, Math.max(1, Number(body.flats_per_floor || 2)));
    const allowedUnitTypes = ['1BHK', '2BHK', '3BHK'];
    const selectedTypes = Array.isArray(body.selected_unit_types) && body.selected_unit_types.length
      ? body.selected_unit_types.filter((t) => allowedUnitTypes.includes(t))
      : ['1BHK', '2BHK'];

    const uploadedPhotos = [];
    if (body.photo_data_url) {
      const saved = saveImageDataUrl({ ownerId, category: 'building', dataUrl: body.photo_data_url });
      uploadedPhotos.push(saved.url);
    }

    const building = {
      id: bId,
      name: String(body.name || '').trim() || 'New Residency',
      address: String(body.address || '').trim() || 'Bengaluru',
      total_floors: totalFloors,
      flats_per_floor: flatsPerFloor,
      selected_unit_types: selectedTypes,
      water_split_rule: 'equal_occupied',
      latitude: Number(body.latitude ?? 12.9716),
      longitude: Number(body.longitude ?? 77.5946),
      amenities: Array.isArray(body.amenities) ? body.amenities : ['RO Filter', 'Geyser', 'Watchman Security'],
      photos: uploadedPhotos,
      nearby: body.nearby || {
        main_road: { name: 'Main Road', distance_km: Number(body.main_road_km ?? 0.3) },
        hospital: { name: 'City Hospital', distance_km: Number(body.hospital_km ?? 1.5) },
        school: { name: 'Public School', distance_km: Number(body.school_km ?? 0.9) },
        mall: { name: 'Central Mall', distance_km: Number(body.mall_km ?? 2.2) },
        garden: { name: 'Neighborhood Park', distance_km: Number(body.garden_km ?? 0.5) },
        function_hall: { name: 'Community Hall', distance_km: Number(body.function_hall_km ?? 1.4) },
        railway: { name: 'Railway Station', distance_km: Number(body.railway_km ?? 5.5) },
        airport: { name: 'Airport', distance_km: Number(body.airport_km ?? 35.0) }
      },
      tank_clean_interval_days: 90,
      last_tank_clean_date: new Date().toISOString().slice(0, 10),
      last_filter_service_date: new Date().toISOString().slice(0, 10)
    };
    db.buildings.push(building);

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
          status: 'vacant',
          is_listed: true,
          amenities: [...building.amenities],
          photos: [...uploadedPhotos]
        });
      }
    }

    addAudit(db, {
      userId: session.user_id,
      role: 'operator',
      action: 'OPERATOR_BUILDING_CREATED',
      resourceType: 'building',
      resourceId: bId,
      summary: `Operator added building ${building.name} (${totalFloors} floors) with map coordinates`
    });
    saveOwnerDb(ownerId, db);
    return sendJson(res, 201, { ok: true, building, dashboard: buildOperatorDashboard(session.user_id) });
  }

  // Operator updates a flat's photos, amenities, or listing visibility
  const roomUpdateMatch = urlPath.match(/^\/api\/operator\/rooms\/([^/]+)\/update$/);
  if (req.method === 'POST' && roomUpdateMatch) {
    const roomId = roomUpdateMatch[1];
    const body = await readBody(req);
    const ownerId = String(body.owner_id || '').trim();
    if (!ownerId) return sendJson(res, 400, { error: 'Owner ID is required.' });

    const db = readOwnerDb(ownerId);
    const room = db.rooms.find((r) => r.id === roomId);
    if (!room) return sendJson(res, 404, { error: 'Flat not found.' });

    if (Array.isArray(body.amenities)) room.amenities = body.amenities;
    if (body.is_listed !== undefined) room.is_listed = Boolean(body.is_listed);
    if (body.photo_data_url) {
      const saved = saveImageDataUrl({ ownerId, category: `flat_${room.room_number}`, dataUrl: body.photo_data_url });
      room.photos = [saved.url, ...(room.photos || [])].slice(0, 6);
    }

    addAudit(db, {
      userId: session.user_id,
      role: 'operator',
      action: 'OPERATOR_FLAT_MEDIA_UPDATED',
      resourceType: 'room',
      resourceId: roomId,
      summary: `Operator updated listing photos/amenities for Flat ${room.room_number}`
    });
    saveOwnerDb(ownerId, db);
    return sendJson(res, 200, { ok: true, room, dashboard: buildOperatorDashboard(session.user_id) });
  }

  // Operator updates customer inquiry status / follow-up notes
  const inqMatch = urlPath.match(/^\/api\/operator\/inquiries\/([^/]+)\/status$/);
  if (req.method === 'POST' && inqMatch) {
    const body = await readBody(req);
    const central = readCentralDb();
    const inq = (central.property_inquiries || []).find((q) => q.id === inqMatch[1]);
    if (!inq) return sendJson(res, 404, { error: 'Inquiry not found.' });
    if (body.status) inq.status = String(body.status);
    if (body.operator_notes !== undefined) inq.operator_notes = String(body.operator_notes);
    inq.updated_at = new Date().toISOString();
    saveCentralDb(central);
    return sendJson(res, 200, { ok: true, inquiry: inq, dashboard: buildOperatorDashboard(session.user_id) });
  }

  // Once a flat is fixed, Operator links Resident's mobile to that Flat & Owner
  if (req.method === 'POST' && urlPath === '/api/operator/link-resident') {
    const body = await readBody(req);
    const ownerId = String(body.owner_id || '').trim();
    const roomId = String(body.room_id || '').trim();
    const residentName = String(body.resident_name || '').trim();
    const phone = String(body.resident_phone || '').replace(/\D/g, '').slice(-10);

    if (!ownerId || !roomId) return sendJson(res, 400, { error: 'Owner and Flat selection are required.' });
    if (!residentName) return sendJson(res, 400, { error: 'Resident full name is required.' });
    if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit Resident mobile number.' });

    const db = readOwnerDb(ownerId);
    const room = db.rooms.find((r) => r.id === roomId);
    if (!room) return sendJson(res, 404, { error: 'Flat not found.' });
    if (room.status === 'occupied') {
      return sendJson(res, 400, { error: 'This flat is already occupied by an active resident.' });
    }

    const central = readCentralDb();
    const phoneHmac = hmacBlindIndex(phone);
    let residentUser = central.users.find((u) => u.phone_hmac === phoneHmac);
    if (!residentUser) {
      residentUser = {
        id: `usr_${crypto.randomBytes(4).toString('hex')}`,
        phone_hmac: phoneHmac,
        phone_encrypted: encryptField(phone),
        phone_masked: maskPhone(phone),
        display_name: residentName,
        mpin_hash: null,
        status: 'active'
      };
      central.users.push(residentUser);
    }

    const joinCode = String(crypto.randomInt(1000, 9999));
    let asg = central.user_assignments.find(
      (a) => a.user_id === residentUser.id && a.owner_id === ownerId && a.room_id === room.id
    );
    if (!asg) {
      asg = {
        id: `asg_${crypto.randomBytes(4).toString('hex')}`,
        user_id: residentUser.id,
        owner_id: ownerId,
        building_id: room.building_id,
        room_id: room.id,
        role: 'resident',
        is_head_of_family: true,
        invite_code_hash: hashSecret(joinCode),
        invite_code_plain_hint: joinCode,
        status: 'pending_kyc'
      };
      central.user_assignments.push(asg);
    } else {
      asg.invite_code_hash = hashSecret(joinCode);
      asg.invite_code_plain_hint = joinCode;
      asg.status = 'pending_kyc';
    }

    const moveInDate = body.move_in_date || new Date().toISOString().slice(0, 10);
    const lockEnd = new Date(moveInDate);
    lockEnd.setMonth(lockEnd.getMonth() + 6);

    const tenancyId = `ten_${crypto.randomBytes(4).toString('hex')}`;
    const tenancy = {
      id: tenancyId,
      room_id: room.id,
      head_user_id: residentUser.id,
      head_name: residentName,
      head_phone_masked: maskPhone(phone),
      move_in_date: moveInDate,
      rent_cycle_day: 5,
      lock_in_months: 6,
      lock_in_end_date: lockEnd.toISOString().slice(0, 10),
      security_deposit: 0,
      status: 'onboarding',
      invite_code_plain_hint: joinCode,
      owner_facilities: null
    };
    db.tenancies.push(tenancy);

    // Owner fills or adjusts private rent/utilities later; default terms start neutral
    db.tenancy_terms_versions.push({
      id: `ver_${crypto.randomBytes(4).toString('hex')}`,
      tenancy_id: tenancyId,
      version_num: 1,
      effective_from: moveInDate,
      effective_to: null,
      base_rent: 0,
      monthly_maintenance: 0,
      electricity_mode: 'not_included',
      meter_number: `MTR-${room.room_number}`,
      last_meter_reading: 0,
      fixed_electricity_charge: 0,
      per_unit_rate: 8,
      watchman_fee_mode: 'included',
      watchman_fee: 0,
      pest_control_charge: 0,
      water_tanker_split_enabled: true,
      change_reason: 'Linked by Operator (Awaiting Owner rent configuration)',
      changed_by: session.user_id,
      created_at: new Date().toISOString()
    });

    room.status = 'occupied';
    room.is_listed = false;

    if (body.inquiry_id) {
      const inq = (central.property_inquiries || []).find((q) => q.id === body.inquiry_id);
      if (inq) {
        inq.status = 'linked';
        inq.linked_tenancy_id = tenancyId;
        inq.updated_at = new Date().toISOString();
      }
    }

    addAudit(db, {
      userId: session.user_id,
      role: 'operator',
      action: 'OPERATOR_RESIDENT_LINKED',
      resourceType: 'tenancy',
      resourceId: tenancyId,
      summary: `Operator linked ${residentName} to Flat ${room.room_number} (Join Code ${joinCode})`
    });

    saveCentralDb(central);
    saveOwnerDb(ownerId, db);

    return sendJson(res, 201, {
      ok: true,
      join_code: joinCode,
      tenancy_id: tenancyId,
      dashboard: buildOperatorDashboard(session.user_id)
    });
  }

  return sendJson(res, 404, { error: 'Operator API route not found.' });
}
