import crypto from 'node:crypto';
import { sha256Hex } from './crypto.mjs';

export function getActiveTermsVersion(tenantDb, tenancyId, asOfDate = new Date().toISOString().slice(0, 10)) {
  const versions = tenantDb.tenancy_terms_versions
    .filter((v) => v.tenancy_id === tenancyId && v.effective_from <= asOfDate)
    .sort((a, b) => b.version_num - a.version_num);
  return versions[0] || tenantDb.tenancy_terms_versions.find((v) => v.tenancy_id === tenancyId) || null;
}

export function isMeteredElectricity(mode) {
  return mode === 'not_included' || mode === 'metered';
}

export function calculateTankerShareForRoom(tenantDb, buildingId, billingMonth) {
  const building = tenantDb.buildings.find((b) => b.id === buildingId);
  if (!building) return { totalTankerCost: 0, occupiedCount: 0, totalRooms: 0, perRoomShare: 0, vacantOwnerShare: 0 };

  const tankerLogs = tenantDb.watchman_daily_logs.filter(
    (l) => l.building_id === buildingId && l.log_type === 'tanker_arrival' && l.captured_offline_at.startsWith(billingMonth)
  );
  const extraTankerEntries = (tenantDb.extra_charges || []).filter(
    (c) => c.building_id === buildingId && c.charge_type === 'tanker_bill' && c.billing_month === billingMonth
  );
  const totalTankerCost =
    tankerLogs.reduce((sum, l) => sum + (Number(l.tanker_cost) || 0), 0) +
    extraTankerEntries.reduce((sum, c) => sum + (Number(c.total_amount) || 0), 0);
  if (totalTankerCost === 0) return { totalTankerCost: 0, occupiedCount: 0, totalRooms: tenantDb.rooms.filter((r) => r.building_id === buildingId).length, perRoomShare: 0, vacantOwnerShare: 0 };

  const buildingRooms = tenantDb.rooms.filter((r) => r.building_id === buildingId);
  const occupiedRooms = buildingRooms.filter((r) => r.status === 'occupied' || r.status === 'notice_period');
  const splitRooms = occupiedRooms.filter((r) => {
    const tenancy = tenantDb.tenancies.find((t) => t.room_id === r.id && ['active', 'notice', 'onboarding'].includes(t.status));
    if (!tenancy) return false;
    const terms = getActiveTermsVersion(tenantDb, tenancy.id);
    return terms?.water_tanker_split_enabled !== false;
  });

  // Split among all flats in building; owner absorbs vacant flats' share
  const denominator = Math.max(buildingRooms.length, 1);
  const perRoomShare = Math.round(totalTankerCost / denominator);
  const vacantOwnerShare = totalTankerCost - perRoomShare * splitRooms.length;

  return {
    totalTankerCost,
    occupiedCount: splitRooms.length,
    totalRooms: buildingRooms.length,
    perRoomShare,
    vacantOwnerShare
  };
}

export function calculateExtraChargesForRoom(tenantDb, buildingId, roomId, billingMonth) {
  const buildingRooms = tenantDb.rooms.filter((r) => r.building_id === buildingId);
  const totalFlats = Math.max(buildingRooms.length, 1);
  const entries = (tenantDb.extra_charges || []).filter(
    (c) =>
      c.charge_type !== 'tanker_bill' &&
      c.building_id === buildingId &&
      c.billing_month === billingMonth &&
      (c.split_mode === 'all_flats' || c.room_id === roomId)
  );
  const items = entries.map((c) => ({
    id: c.id,
    title: c.title,
    split_mode: c.split_mode,
    amount: c.split_mode === 'all_flats' ? Math.round(Number(c.total_amount || 0) / totalFlats) : Number(c.total_amount || 0)
  }));
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  return { total, items };
}

export function computeMonthlyBillPreview(tenantDb, tenancyId, billingMonth, currentUnitsOverride = null) {
  const tenancy = tenantDb.tenancies.find((t) => t.id === tenancyId);
  if (!tenancy) return null;
  const room = tenantDb.rooms.find((r) => r.id === tenancy.room_id);
  const terms = getActiveTermsVersion(tenantDb, tenancyId);
  if (!room || !terms) return null;

  const readings = tenantDb.meter_readings
    .filter((m) => m.tenancy_id === tenancyId)
    .sort((a, b) => a.captured_at.localeCompare(b.captured_at));

  const latestReading = readings[readings.length - 1];
  const monthReading = readings.find((m) => m.billing_month === billingMonth && m.reading_type === 'monthly_cycle');

  const previousUnits = monthReading
    ? monthReading.previous_units
    : (latestReading ? latestReading.current_units : Number(terms.last_meter_reading || 0));
  const currentUnits = currentUnitsOverride !== null
    ? Number(currentUnitsOverride)
    : (monthReading ? monthReading.current_units : previousUnits);

  const unitsConsumed = Math.max(0, Number((currentUnits - previousUnits).toFixed(2)));
  const meteredElec = isMeteredElectricity(terms.electricity_mode);
  const electricityCharge = meteredElec
    ? Math.round(unitsConsumed * terms.per_unit_rate)
    : (terms.electricity_mode === 'included_in_rent' ? 0 : Number(terms.fixed_electricity_charge || 0));

  const monthlyMaintenance = Number(terms.monthly_maintenance || 0);
  const watchmanCharge = terms.watchman_fee_mode === 'extra' ? Number(terms.watchman_fee || 0) : 0;
  const tankerInfo = terms.water_tanker_split_enabled
    ? calculateTankerShareForRoom(tenantDb, room.building_id, billingMonth)
    : { perRoomShare: 0, totalTankerCost: 0 };
  const waterTankerShare = tankerInfo.perRoomShare;
  const pestControlCharge = Number(terms.pest_control_charge || 0);
  const extraCharges = calculateExtraChargesForRoom(tenantDb, room.building_id, room.id, billingMonth);

  const totalDue =
    Number(terms.base_rent) +
    electricityCharge +
    monthlyMaintenance +
    watchmanCharge +
    waterTankerShare +
    pestControlCharge +
    extraCharges.total;

  const paidEntries = tenantDb.ledger_entries.filter(
    (e) => e.tenancy_id === tenancyId && e.billing_month === billingMonth && e.direction === 'credit'
  );
  const totalPaid = paidEntries.reduce((s, e) => s + e.amount, 0);

  return {
    tenancy_id: tenancyId,
    room_number: room.room_number,
    billing_month: billingMonth,
    terms_version: terms.version_num,
    base_rent: terms.base_rent,
    electricity_mode: terms.electricity_mode,
    meter_number: terms.meter_number || '',
    last_meter_reading: Number(terms.last_meter_reading ?? previousUnits),
    previous_units: previousUnits,
    current_units: currentUnits,
    units_consumed: unitsConsumed,
    per_unit_rate: terms.per_unit_rate,
    electricity_charge: electricityCharge,
    monthly_maintenance: monthlyMaintenance,
    watchman_fee_mode: terms.watchman_fee_mode,
    watchman_charge: watchmanCharge,
    water_tanker_share: waterTankerShare,
    pest_control_charge: pestControlCharge,
    extra_charges_total: extraCharges.total,
    extra_charges_items: extraCharges.items,
    total_due: totalDue,
    total_paid: totalPaid,
    balance_due: Math.max(0, totalDue - totalPaid),
    status: totalPaid >= totalDue ? 'paid' : (monthReading || !meteredElec ? 'billed' : 'pending_meter')
  };
}

export function issueLockedDualReceipt(tenantDb, { tenancyId, billingMonth, amount, paymentMode, gatewayRef, actorUserId }) {
  const tenancy = tenantDb.tenancies.find((t) => t.id === tenancyId);
  const room = tenantDb.rooms.find((r) => r.id === tenancy.room_id);
  const building = tenantDb.buildings.find((b) => b.id === room.building_id);
  const bill = computeMonthlyBillPreview(tenantDb, tenancyId, billingMonth);

  const idempotencyKey = `pay:${tenancyId}:${billingMonth}:${Date.now()}`;
  const entry = {
    id: crypto.randomUUID(),
    tenancy_id: tenancyId,
    billing_month: billingMonth,
    entry_type: 'payment',
    direction: 'credit',
    amount: Number(amount),
    description: `Rent payment via ${paymentMode.toUpperCase()} (${gatewayRef})`,
    idempotency_key: idempotencyKey,
    created_at: new Date().toISOString()
  };
  tenantDb.ledger_entries.push(entry);

  const issuedAt = new Date().toISOString();
  const receiptNumber = `NV-${billingMonth.replace('-', '')}-${room.room_number}-${String(tenantDb.rent_receipts.length + 101)}`;

  const receiptPayload = {
    receipt_number: receiptNumber,
    tenancy_id: tenancyId,
    building_name: building.name,
    room_number: room.room_number,
    resident_name: tenancy.head_name,
    billing_month: billingMonth,
    breakdown: bill,
    total_paid: Number(amount),
    payment_mode: paymentMode,
    gateway_ref: gatewayRef,
    issued_at: issuedAt
  };

  const payloadSha256 = sha256Hex(receiptPayload);
  const receipt = {
    id: crypto.randomUUID(),
    ...receiptPayload,
    payload_sha256: payloadSha256,
    locked: true,
    dual_copies: ['owner_copy', 'resident_copy'],
    issued_by: actorUserId
  };
  tenantDb.rent_receipts.push(receipt);
  return receipt;
}

/**
 * Recomputes canonical receipt payload SHA-256 and verifies integrity in constant time.
 */
export function verifyReceiptIntegrity(receipt) {
  if (!receipt || !receipt.payload_sha256) return false;
  const canonical = {
    receipt_number: receipt.receipt_number,
    tenancy_id: receipt.tenancy_id,
    building_name: receipt.building_name,
    room_number: receipt.room_number,
    resident_name: receipt.resident_name,
    billing_month: receipt.billing_month,
    ...(receipt.breakdown !== undefined ? { breakdown: receipt.breakdown } : {}),
    total_paid: receipt.total_paid,
    payment_mode: receipt.payment_mode,
    gateway_ref: receipt.gateway_ref,
    issued_at: receipt.issued_at
  };
  const recomputed = sha256Hex(canonical);
  const a = Buffer.from(recomputed, 'utf8');
  const b = Buffer.from(String(receipt.payload_sha256), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function computeMoveOutSettlement(tenantDb, tenancyId, { finalUnits, fixtureDeductions = [], waiveLockIn = false, moveOutDate }) {
  const tenancy = tenantDb.tenancies.find((t) => t.id === tenancyId);
  if (!tenancy) return null;
  const terms = getActiveTermsVersion(tenantDb, tenancyId);
  const readings = tenantDb.meter_readings
    .filter((m) => m.tenancy_id === tenancyId)
    .sort((a, b) => a.captured_at.localeCompare(b.captured_at));
  const lastReading = readings[readings.length - 1];
  const prevUnits = lastReading ? lastReading.current_units : 0;
  const finalConsumed = Math.max(0, Number(finalUnits) - prevUnits);
  const finalElectricityCost = isMeteredElectricity(terms.electricity_mode)
    ? Math.round(finalConsumed * terms.per_unit_rate)
    : 0;

  const lockInViolated = moveOutDate < tenancy.lock_in_end_date;
  const lockInPenalty = lockInViolated && !waiveLockIn ? Math.round(terms.base_rent * 0.5) : 0;
  const fixtureTotal = fixtureDeductions.reduce((s, d) => s + Number(d.cost || 0), 0);
  const totalDeductions = finalElectricityCost + lockInPenalty + fixtureTotal;
  const refundableDeposit = Math.max(0, tenancy.security_deposit - totalDeductions);

  return {
    tenancy_id: tenancyId,
    security_deposit: tenancy.security_deposit,
    lock_in_end_date: tenancy.lock_in_end_date,
    move_out_date: moveOutDate,
    lock_in_violated: lockInViolated,
    lock_in_waived: waiveLockIn,
    lock_in_penalty: lockInPenalty,
    previous_units: prevUnits,
    final_units: Number(finalUnits),
    final_units_consumed: finalConsumed,
    final_electricity_cost: finalElectricityCost,
    fixture_deductions: fixtureDeductions,
    fixture_total: fixtureTotal,
    total_deductions: totalDeductions,
    refundable_deposit: refundableDeposit
  };
}

function daysUntilNextRentCycle(asOfDate, rentCycleDay) {
  const base = new Date(`${asOfDate}T00:00:00Z`);
  if (Number.isNaN(base.getTime())) return 999;
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = Math.min(28, Math.max(1, Number(rentCycleDay || 5)));

  let target = new Date(Date.UTC(year, month, day));
  if (target < base) {
    target = new Date(Date.UTC(year, month + 1, day));
  }
  return Math.round((target.getTime() - base.getTime()) / 86400000);
}

/**
 * Idempotent 3-days-before rent cycle billing & reminder runner.
 * Uses deterministic idempotency keys (`tenancyId:YYYY-MM:rent_cycle`) so retries never double-bill or double-notify.
 */
export function runIdempotentRentCycle(tenantDb, {
  asOfDate = new Date().toISOString().slice(0, 10),
  billingMonth = asOfDate.slice(0, 7),
  forceAllActive = false
} = {}) {
  const eligibleTenancies = tenantDb.tenancies.filter((t) => ['active', 'notice'].includes(t.status));
  const generatedEntries = [];
  const notificationsSent = [];
  let skippedDuplicates = 0;

  for (const tenancy of eligibleTenancies) {
    const daysLeft = daysUntilNextRentCycle(asOfDate, tenancy.rent_cycle_day);
    if (!forceAllActive && (daysLeft < 0 || daysLeft > 3)) {
      continue;
    }

    const idempotencyKey = `${tenancy.id}:${billingMonth}:rent_cycle`;
    const alreadyBilled = tenantDb.ledger_entries.some((e) => e.idempotency_key === idempotencyKey);
    if (alreadyBilled) {
      skippedDuplicates += 1;
      continue;
    }

    const bill = computeMonthlyBillPreview(tenantDb, tenancy.id, billingMonth);
    if (!bill) continue;

    const entry = {
      id: crypto.randomUUID(),
      tenancy_id: tenancy.id,
      billing_month: billingMonth,
      entry_type: 'rent_cycle',
      direction: 'debit',
      amount: bill.total_due,
      description: `Monthly rent cycle (${billingMonth}) • Terms v${bill.terms_version}`,
      idempotency_key: idempotencyKey,
      created_at: new Date().toISOString()
    };
    tenantDb.ledger_entries.push(entry);
    generatedEntries.push(entry);

    const notifyKey = `${idempotencyKey}:notify`;
    if (!tenantDb.notifications_log.some((n) => n.idempotency_key === notifyKey)) {
      const note = {
        id: crypto.randomUUID(),
        channel: 'whatsapp',
        recipient_masked: tenancy.head_phone_masked,
        template: 'RENT_CYCLE_3DAY_REMINDER',
        idempotency_key: notifyKey,
        message: `Hi ${tenancy.head_name}, Room ${bill.room_number} rent cycle (${billingMonth}) due on day ${tenancy.rent_cycle_day}: ₹${bill.total_due.toLocaleString('en-IN')}.`,
        sent_at: new Date().toISOString()
      };
      tenantDb.notifications_log.unshift(note);
      notificationsSent.push(note);
    }
  }

  return {
    billing_month: billingMonth,
    as_of_date: asOfDate,
    processed_count: generatedEntries.length,
    skipped_duplicates: skippedDuplicates,
    generated_entries: generatedEntries,
    notifications_sent: notificationsSent
  };
}
