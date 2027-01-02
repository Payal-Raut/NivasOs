/**
 * NivasOS Dashboard & Public Discovery Builders
 * ---------------------------------------------------------------------------
 * Builds role-specific payloads so each user sees ONLY what they are allowed
 * to see:
 *   - Public Discovery: photos, amenities, Google Map lat/long, nearby places, Operator contact (NO Owner phone!)
 *   - Operator Dashboard: Owners, buildings, flats, photos, customer inquiries (ZERO Owner/Resident finances or KYC!)
 *   - Owner Dashboard: complete financials, KYC vault, bills, receipts, Watchman upkeep logs
 *   - Resident Dashboard: personal rent/UPI/receipts, Given Facilities, 1 past resident, nearby map
 *   - Watchman Dashboard: property gate/cleaning/tanker upkeep + meter capture
 */
import { decryptField } from './crypto.mjs';
import {
  OPERATOR_PUBLIC_CONTACT,
  getDbIsolationOverview,
  readCentralDb,
  readOwnerDb,
  resolveOwnerDbMeta
} from './db-router.mjs';
import {
  calculateTankerShareForRoom,
  computeMonthlyBillPreview,
  getActiveTermsVersion
} from './billing.mjs';
import { buildUpiPaymentIntent } from './providers.mjs';
import { getCurrentBillingMonth } from './http-utils.mjs';

/** Safely decrypts a user's mobile number from the central database. */
export function getUserPhone(central, userId) {
  if (!userId) return null;
  const usr = central.users.find((u) => u.id === userId);
  if (!usr?.phone_encrypted) return null;
  try {
    return decryptField(usr.phone_encrypted);
  } catch {
    return null;
  }
}

/** Summarizes workspace details for a central user_assignment row. */
export function formatAssignmentSummary(central, assignment) {
  if (assignment.role === 'operator') {
    return {
      assignment_id: assignment.id,
      owner_id: 'platform_operator',
      business_name: 'NivasOS Operator Console',
      db_name: 'central_control_plane.db',
      role: 'operator',
      building_id: null,
      building_name: null,
      room_id: null,
      room_number: null,
      status: assignment.status
    };
  }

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
      // Ignore if owner DB file is missing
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

/** Privacy-safe summary of 1 past tenant for handover reference (no phone exposed). */
export function getPastResidentSummary(db, roomId) {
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

/**
 * Builds public flat search listings across all registered properties.
 * Strictly strips Owner phone numbers and any private rent/tenant financials,
 * displaying ONLY the Operator middleman contact for enquiries.
 */
export function buildPublicListings(filters = {}) {
  const central = readCentralDb();
  const q = String(filters.q || '').trim().toLowerCase();
  const unitTypeFilter = String(filters.unit_type || '').trim();
  const amenityFilter = String(filters.amenity || '').trim().toLowerCase();
  const includeNotice = filters.include_notice !== false;
  const maxMainRoadKm = filters.max_road_km ? Number(filters.max_road_km) : null;

  const listings = [];
  for (const reg of central.owners_registry) {
    let db;
    try {
      db = readOwnerDb(reg.owner_id);
    } catch {
      continue;
    }

    for (const room of db.rooms) {
      const available = room.status === 'vacant' || (includeNotice && room.status === 'notice_period');
      if (!available || room.is_listed === false) continue;

      const b = db.buildings.find((x) => x.id === room.building_id);
      if (!b) continue;

      const combinedAmenities = Array.from(new Set([...(b.amenities || []), ...(room.amenities || [])]));
      const combinedPhotos = [...(room.photos || []), ...(b.photos || [])];
      const nearby = b.nearby || {};

      if (unitTypeFilter && unitTypeFilter !== 'all' && room.unit_type !== unitTypeFilter) continue;
      if (amenityFilter && !combinedAmenities.some((a) => a.toLowerCase().includes(amenityFilter))) continue;
      if (maxMainRoadKm !== null && Number.isFinite(maxMainRoadKm)) {
        const roadKm = Number(nearby.main_road?.distance_km ?? 99);
        if (roadKm > maxMainRoadKm) continue;
      }
      if (q) {
        const hay = `${b.name} ${b.address} ${room.room_number} ${room.unit_type} ${combinedAmenities.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }

      listings.push({
        owner_id: reg.owner_id,
        property_group: reg.business_name,
        building_id: b.id,
        building_name: b.name,
        address: b.address,
        room_id: room.id,
        room_number: room.room_number,
        floor_number: room.floor_number,
        unit_type: room.unit_type,
        status: room.status,
        latitude: b.latitude ?? 12.9716,
        longitude: b.longitude ?? 77.5946,
        nearby,
        amenities: combinedAmenities,
        photos: combinedPhotos,
        operator_contact: OPERATOR_PUBLIC_CONTACT
      });
    }
  }

  return {
    listings,
    operator_contact: OPERATOR_PUBLIC_CONTACT,
    total_available: listings.length
  };
}

/**
 * Builds the Operator workspace dashboard.
 * PRIVACY RULE: Zero private Owner-Resident financial figures (rent, maintenance,
 * receipts, ledgers, deposits, or decrypted Aadhaar/PAN) are included here.
 */
export function buildOperatorDashboard(userId) {
  const central = readCentralDb();
  const owners = central.owners_registry.map((reg) => {
    const ownerUser = central.users.find((u) => u.id === reg.primary_user_id);
    let db = { buildings: [], rooms: [], tenancies: [] };
    try {
      db = readOwnerDb(reg.owner_id);
    } catch {
      // Fallback empty
    }

    const activeTenanciesByRoom = new Map(
      db.tenancies
        .filter((t) => ['invited', 'onboarding', 'active', 'notice'].includes(t.status))
        .map((t) => [t.room_id, t])
    );

    return {
      owner_id: reg.owner_id,
      business_name: reg.business_name,
      owner_name: ownerUser?.display_name || 'Owner',
      owner_phone_masked: ownerUser?.phone_masked || '',
      db_name: reg.db_name,
      buildings: db.buildings.map((b) => ({
        id: b.id,
        name: b.name,
        address: b.address,
        total_floors: b.total_floors,
        flats_per_floor: b.flats_per_floor,
        selected_unit_types: b.selected_unit_types,
        latitude: b.latitude ?? 12.9716,
        longitude: b.longitude ?? 77.5946,
        nearby: b.nearby || {},
        amenities: b.amenities || [],
        photos: b.photos || []
      })),
      rooms: db.rooms.map((r) => {
        const activeTen = activeTenanciesByRoom.get(r.id);
        return {
          id: r.id,
          building_id: r.building_id,
          room_number: r.room_number,
          floor_number: r.floor_number,
          unit_type: r.unit_type,
          status: r.status,
          is_listed: r.is_listed !== false,
          amenities: r.amenities || [],
          photos: r.photos || [],
          linked_resident: activeTen
            ? {
                tenancy_id: activeTen.id,
                head_name: activeTen.head_name,
                head_phone_masked: activeTen.head_phone_masked,
                status: activeTen.status,
                join_code_hint: activeTen.invite_code_plain_hint || null
              }
            : null
        };
      })
    };
  });

  const inquiries = (central.property_inquiries || []).map((q) => {
    const ownerEntry = owners.find((o) => o.owner_id === q.owner_id);
    const bld = ownerEntry?.buildings.find((b) => b.id === q.building_id);
    return {
      ...q,
      customer_phone: (() => {
        try {
          return decryptField(q.customer_phone_encrypted);
        } catch {
          return null;
        }
      })(),
      owner_business_name: ownerEntry?.business_name || q.owner_id,
      building_name: bld?.name || q.building_id
    };
  });

  return {
    operator_contact: OPERATOR_PUBLIC_CONTACT,
    actor_user_id: userId,
    financial_privacy_enforced: true,
    owners,
    inquiries
  };
}

/** Builds the private Property Owner dashboard (isolated to their own DB). */
export function buildOwnerDashboard(ownerId, userId) {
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
    operator_contact: OPERATOR_PUBLIC_CONTACT,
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

/** Builds the linked Resident's personal home dashboard. */
export function buildResidentDashboard(session) {
  const db = readOwnerDb(session.owner_id);
  const ownerMeta = resolveOwnerDbMeta(session.owner_id);
  const currentMonth = getCurrentBillingMonth();

  const tenancy = db.tenancies.find(
    (t) => t.room_id === session.room_id && ['invited', 'onboarding', 'active', 'notice'].includes(t.status)
  ) || db.tenancies.find(
    (t) => t.head_user_id === session.user_id && ['invited', 'onboarding', 'active', 'notice'].includes(t.status)
  );

  if (!tenancy) {
    return { owner: ownerMeta, operator_contact: OPERATOR_PUBLIC_CONTACT, tenancy: null };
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
    operator_contact: OPERATOR_PUBLIC_CONTACT,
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

/** Builds the Watchman / Building Security Staff dashboard. */
export function buildWatchmanDashboard(session) {
  const db = readOwnerDb(session.owner_id);
  const ownerMeta = resolveOwnerDbMeta(session.owner_id);
  const building = db.buildings.find((b) => b.id === session.building_id) || db.buildings[0];
  const currentMonth = getCurrentBillingMonth();

  const buildingRooms = building
    ? db.rooms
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
        })
    : [];

  const logs = building
    ? db.watchman_daily_logs
        .filter((l) => l.building_id === building.id)
        .sort((a, b) => b.captured_offline_at.localeCompare(a.captured_offline_at))
    : [];

  const ratings = building ? db.staff_ratings.filter((r) => r.building_id === building.id) : [];
  const avgStars = ratings.length
    ? Number((ratings.reduce((s, r) => s + r.stars, 0) / ratings.length).toFixed(1))
    : 5.0;

  return {
    owner: ownerMeta,
    building: building || { name: 'Assigned Property' },
    rooms: buildingRooms,
    logs,
    avg_stars: avgStars,
    ratings_count: ratings.length,
    current_month: currentMonth
  };
}
