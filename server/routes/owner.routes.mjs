/**
 * NivasOS Private Property Owner Routes
 * ---------------------------------------------------------------------------
 * Strictly gated to `session.role === 'owner'` with Step-Up MPIN verified.
 * Handles private financial & tenancy workflows:
 *   - Monthly billing cycles, live-edit effective-date terms, rent receipts
 *   - Electric meter readings (with AI camera extraction support)
 *   - Tanker & building extra-charge splits
 *   - Encrypted Aadhaar/PAN KYC verification & 60s watermarked reveal
 *   - Watchman/security staff assignment & move-out deposit settlement
 */
import crypto from 'node:crypto';
import {
  decryptField,
  encryptField,
  hashSecret,
  hmacBlindIndex,
  maskPhone,
  signJwt,
  verifySecret
} from '../crypto.mjs';
import { readCentralDb, readOwnerDb, saveCentralDb, saveOwnerDb } from '../db-router.mjs';
import {
  computeMonthlyBillPreview,
  computeMoveOutSettlement,
  isMeteredElectricity,
  issueLockedDualReceipt,
  runIdempotentRentCycle
} from '../billing.mjs';
import { buildOwnerDashboard } from '../dashboards.mjs';
import {
  addAudit,
  checkMpinLockout,
  clearMpinFailures,
  csvEscape,
  getCurrentBillingMonth,
  readBody,
  recordMpinFailure,
  sendCsv,
  sendJson
} from '../http-utils.mjs';

export async function handleOwnerRoutes(req, res, urlPath, searchParams, session) {
  if (!urlPath.startsWith('/api/owner/')) return false;

  if (session.role !== 'owner') {
    return sendJson(res, 403, { error: 'Owner role required for this endpoint.' });
  }
  if (!session.mpin_verified) {
    return sendJson(res, 403, { error: 'Owner Step-Up MPIN verification required.' });
  }

  if (req.method === 'GET' && urlPath === '/api/owner/dashboard') {
    return sendJson(res, 200, buildOwnerDashboard(session.owner_id, session.user_id));
  }

  if (req.method === 'POST' && urlPath === '/api/owner/billing/run-cycle') {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const result = runIdempotentRentCycle(db, {
      billingMonth: body.billing_month || getCurrentBillingMonth(),
      todayDate: body.today_date || new Date().toISOString().slice(0, 10),
      forceAllActive: Boolean(body.force_all_active),
      actorUserId: session.user_id
    });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, result, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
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
      latitude: Number(body.latitude ?? 12.9716),
      longitude: Number(body.longitude ?? 77.5946),
      amenities: Array.isArray(body.amenities) ? body.amenities : ['RO Filter', 'Geyser', 'Watchman Security'],
      photos: Array.isArray(body.photos) ? body.photos : [],
      nearby: body.nearby || {},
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
          status: 'vacant',
          is_listed: true,
          amenities: [...building.amenities],
          photos: []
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
            status: 'vacant',
            is_listed: true,
            amenities: [...building.amenities],
            photos: []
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
      summary: `Created ${building.name} (${totalFloors} floors, ${createdCount} flats)`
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

    if (body.name !== undefined && String(body.name).trim()) building.name = String(body.name).trim();
    if (body.address !== undefined && String(body.address).trim()) building.address = String(body.address).trim();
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
        if (['1BHK', '2BHK', '3BHK'].includes(upd.unit_type)) room.unit_type = upd.unit_type;
        if (upd.floor_number !== undefined) room.floor_number = Math.min(30, Math.max(1, Number(upd.floor_number || room.floor_number)));
        if (upd.room_number !== undefined && String(upd.room_number).trim()) room.room_number = String(upd.room_number).trim();
      }
    }

    addAudit(db, {
      userId: session.user_id,
      role: 'owner',
      action: 'BUILDING_UPDATED',
      resourceType: 'building',
      resourceId: bId,
      summary: `Updated building ${building.name}`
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
      status: 'vacant',
      is_listed: true,
      amenities: [...(building.amenities || [])],
      photos: []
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
      summary: `Removed vacant Flat ${room.room_number}`
    });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  // Building Watchman / Gate Security assignment (no personal cook/helper marketplace)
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
      asg.invite_code_plain_hint = joinCode;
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
    const asg = central.user_assignments.find((a) => a.id === asgId && ['watchman', 'cleaner'].includes(a.role));
    if (!asg) return sendJson(res, 404, { error: 'Staff assignment not found.' });
    if (asg.owner_id !== session.owner_id) return sendJson(res, 403, { error: 'Cross-owner staff access denied.' });

    asg.status = 'revoked';
    for (const dev of central.trusted_devices) {
      if (dev.user_id === asg.user_id && !dev.revoked_at) dev.revoked_at = new Date().toISOString();
    }
    saveCentralDb(central);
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

    const splitMode = chargeType === 'tanker_bill' ? 'all_flats' : (body.split_mode === 'single_flat' ? 'single_flat' : 'all_flats');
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
      created_by_user_id: session.user_id,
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
      summary: `${title} (${billingMonth}): ₹${totalAmount}`
    });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 201, { ok: true, extra_charge: entry, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  const deleteExtraMatch = urlPath.match(/^\/api\/owner\/extra-charges\/([^/]+)\/delete$/);
  if (req.method === 'POST' && deleteExtraMatch) {
    const db = readOwnerDb(session.owner_id);
    const before = (db.extra_charges || []).length;
    db.extra_charges = (db.extra_charges || []).filter((c) => c.id !== deleteExtraMatch[1]);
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
    if (room.status !== 'vacant') return sendJson(res, 400, { error: 'Room is not vacant.' });

    const phone = String(body.head_phone || '').replace(/\D/g, '').slice(-10);
    if (phone.length !== 10) return sendJson(res, 400, { error: 'Enter a valid 10-digit Head of Family mobile number.' });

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
        invite_code_plain_hint: joinCode,
        status: 'pending_kyc'
      });
    } else {
      existingAsg.invite_code_hash = hashSecret(joinCode);
      existingAsg.invite_code_plain_hint = joinCode;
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
      return sendJson(res, 400, { error: 'Meter number is required when electricity is separate.' });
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
    room.is_listed = false;
    const building = db.buildings.find((b) => b.id === room.building_id);
    db.notifications_log.unshift({
      id: `ntf_${crypto.randomBytes(4).toString('hex')}`,
      channel: 'whatsapp',
      recipient_masked: maskPhone(phone),
      template: 'TENANT_ONBOARD_INVITE',
      message: `Welcome ${tenancy.head_name}! ${building?.name || 'Building'} Room ${room.room_number} is ready. Join Code: ${joinCode}.`,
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
    return sendJson(res, 201, { ok: true, join_code: joinCode, tenancy, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  const termsMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/terms$/);
  if (req.method === 'POST' && termsMatch) {
    const tenancyId = termsMatch[1];
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const tenancy = db.tenancies.find((t) => t.id === tenancyId);
    if (!tenancy) return sendJson(res, 404, { error: 'Tenancy not found.' });

    const effectiveFrom = body.effective_from || new Date().toISOString().slice(0, 10);
    const existingVersions = db.tenancy_terms_versions.filter((v) => v.tenancy_id === tenancyId).sort((a, b) => b.version_num - a.version_num);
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
      summary: `Created terms v${newVersion.version_num} effective ${effectiveFrom}`
    });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, version: newVersion, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  const familyMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/family$/);
  if (req.method === 'POST' && familyMatch) {
    const tenancyId = familyMatch[1];
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const tenancy = db.tenancies.find((t) => t.id === tenancyId);
    if (!tenancy) return sendJson(res, 404, { error: 'Tenancy not found.' });

    const member = {
      id: `fam_${crypto.randomBytes(4).toString('hex')}`,
      tenancy_id: tenancyId,
      full_name: String(body.full_name || '').trim(),
      relation: String(body.relation || 'Family').trim(),
      phone_encrypted: encryptField(String(body.phone || '')),
      phone_masked: maskPhone(String(body.phone || '')),
      effective_from: body.effective_from || new Date().toISOString().slice(0, 10)
    };
    db.family_members.push(member);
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

    const readings = db.meter_readings.filter((m) => m.tenancy_id === tenancyId).sort((a, b) => a.captured_at.localeCompare(b.captured_at));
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
      photo_label: `Meter #${room.room_number} • ${currentUnits} kWh${body.ai_extracted ? ' (AI Extracted)' : ' (Verified)'}`,
      photo_key: body.photo_key || null,
      ai_extracted: Boolean(body.ai_extracted),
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
      message: `Room ${room.room_number} ${billingMonth} bill ready: ₹${bill.total_due.toLocaleString('en-IN')}.`,
      sent_at: new Date().toISOString()
    });
    addAudit(db, {
      userId: session.user_id,
      role: 'owner',
      action: 'METER_BILL_TRIGGERED',
      resourceType: 'meter_reading',
      resourceId: newReading.id,
      summary: `Captured ${currentUnits} kWh for Room ${room.room_number}; bill ₹${bill.total_due}`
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
    if (!Number.isFinite(amount) || amount <= 0) return sendJson(res, 400, { error: 'Nothing due to pay.' });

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
    if (tenancy.status === 'moved_out') return sendJson(res, 400, { error: 'Tenancy has already been moved out.' });

    const moveOutDate = body.move_out_date || new Date().toISOString().slice(0, 10);
    const settlement = computeMoveOutSettlement(db, tenancyId, {
      finalUnits: body.final_units,
      fixtureDeductions: body.fixture_deductions || [],
      waiveLockIn: Boolean(body.waive_lock_in),
      moveOutDate
    });

    if (body.confirm_settlement) {
      if (settlement.lock_in_violated && !body.waive_lock_in && !body.apply_penalty) {
        return sendJson(res, 400, { error: 'Lock-in active. Choose Apply Lock-In Penalty or Owner Mutual Waiver.' });
      }
      tenancy.status = 'moved_out';
      tenancy.move_out_settled_at = new Date().toISOString();
      tenancy.lock_in_waived_by_owner = Boolean(body.waive_lock_in);
      const room = db.rooms.find((r) => r.id === tenancy.room_id);
      if (room) {
        room.status = 'vacant';
        room.is_listed = true;
      }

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

      const central = readCentralDb();
      let centralUpdated = false;
      for (const asg of central.user_assignments) {
        if (asg.owner_id === session.owner_id && asg.room_id === tenancy.room_id && asg.role === 'resident' && asg.status !== 'revoked') {
          asg.status = 'revoked';
          centralUpdated = true;
        }
      }
      if (centralUpdated) saveCentralDb(central);

      addAudit(db, {
        userId: session.user_id,
        role: 'owner',
        action: 'MOVE_OUT_SETTLED',
        resourceType: 'tenancy',
        resourceId: tenancyId,
        summary: `Settled Room ${room?.room_number}; Refund ₹${settlement.refundable_deposit}`
      });
      saveOwnerDb(session.owner_id, db);
    }

    return sendJson(res, 200, { ok: true, settlement, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  const kycRevealMatch = urlPath.match(/^\/api\/owner\/kyc\/([^/]+)\/reveal$/);
  if (req.method === 'POST' && kycRevealMatch) {
    const lock = checkMpinLockout(session.user_id);
    if (lock.locked) return sendJson(res, 429, { error: `Too many failed MPIN attempts. Try again in ${lock.retryAfterSeconds}s.` });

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
    const signedToken = signJwt({ purpose: 'kyc_signed_url', owner_id: session.owner_id, kyc_id: kycId, user_id: session.user_id, watermark }, 60);

    addAudit(db, {
      userId: session.user_id,
      role: 'owner',
      action: 'KYC_UNMASKED_VIEW',
      resourceType: 'kyc_document',
      resourceId: kycId,
      summary: `Owner unlocked ${doc.doc_type.toUpperCase()} for ${doc.member_name}`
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
    const db = readOwnerDb(session.owner_id);
    const doc = db.kyc_documents.find((k) => k.id === kycVerifyMatch[1]);
    if (!doc) return sendJson(res, 404, { error: 'KYC document not found.' });
    doc.verified_by_owner_at = new Date().toISOString();
    addAudit(db, { userId: session.user_id, role: 'owner', action: 'KYC_VERIFIED', resourceType: 'kyc_document', resourceId: doc.id, summary: `Verified KYC for ${doc.member_name}` });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  const noticeMatch = urlPath.match(/^\/api\/owner\/tenancies\/([^/]+)\/notice$/);
  if (req.method === 'POST' && noticeMatch) {
    const db = readOwnerDb(session.owner_id);
    const tenancy = db.tenancies.find((t) => t.id === noticeMatch[1] && t.status !== 'moved_out');
    if (!tenancy) return sendJson(res, 404, { error: 'Active tenancy not found.' });
    const room = db.rooms.find((r) => r.id === tenancy.room_id);
    tenancy.status = 'notice';
    tenancy.move_out_requested_at = new Date().toISOString().slice(0, 10);
    if (room) {
      room.status = 'notice_period';
      room.is_listed = true;
    }
    addAudit(db, { userId: session.user_id, role: 'owner', action: 'TENANCY_NOTICE_LOGGED', resourceType: 'tenancy', resourceId: tenancy.id, summary: `Room ${room?.room_number} placed on notice` });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  if (req.method === 'GET' && urlPath === '/api/owner/ledger/export') {
    const db = readOwnerDb(session.owner_id);
    const monthFilter = searchParams.get('month');
    const entries = monthFilter ? db.ledger_entries.filter((e) => e.billing_month === monthFilter) : db.ledger_entries;
    const header = ['id', 'tenancy_id', 'billing_month', 'entry_type', 'direction', 'amount_inr', 'description', 'idempotency_key', 'created_at'];
    const rows = entries.map((e) => [e.id, e.tenancy_id, e.billing_month, e.entry_type, e.direction, e.amount, e.description, e.idempotency_key, e.created_at].map(csvEscape).join(','));
    return sendCsv(res, `nivas-ledger-${session.owner_id}-${monthFilter || 'all'}.csv`, [header.join(','), ...rows].join('\n'));
  }

  const ticketMatch = urlPath.match(/^\/api\/owner\/tickets\/([^/]+)\/status$/);
  if (req.method === 'POST' && ticketMatch) {
    const body = await readBody(req);
    const db = readOwnerDb(session.owner_id);
    const ticket = db.tickets.find((t) => t.id === ticketMatch[1]);
    if (!ticket) return sendJson(res, 404, { error: 'Ticket not found.' });
    ticket.status = body.status || 'resolved';
    if (ticket.status === 'resolved' || ticket.status === 'closed') ticket.resolved_at = new Date().toISOString();
    addAudit(db, { userId: session.user_id, role: 'owner', action: 'TICKET_UPDATED', resourceType: 'ticket', resourceId: ticket.id, summary: `Ticket "${ticket.title}" marked ${ticket.status}` });
    saveOwnerDb(session.owner_id, db);
    return sendJson(res, 200, { ok: true, ticket, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  const deviceMatch = urlPath.match(/^\/api\/owner\/devices\/([^/]+)\/revoke$/);
  if (req.method === 'POST' && deviceMatch) {
    const central = readCentralDb();
    const dev = central.trusted_devices.find((d) => d.id === deviceMatch[1]);
    if (!dev) return sendJson(res, 404, { error: 'Trusted device not found.' });
    const belongsToOwner = central.user_assignments.some(
      (a) => a.owner_id === session.owner_id && a.user_id === dev.user_id
    );
    if (!belongsToOwner) return sendJson(res, 403, { error: 'Cross-owner device revocation denied.' });
    dev.revoked_at = new Date().toISOString();
    saveCentralDb(central);
    return sendJson(res, 200, { ok: true, dashboard: buildOwnerDashboard(session.owner_id, session.user_id) });
  }

  return sendJson(res, 404, { error: 'Owner API route not found.' });
}
