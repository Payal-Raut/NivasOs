/**
 * NivasOS Light SQL Store (Built-in Node v24 `node:sqlite`)
 * ---------------------------------------------------------------------------
 * Uses built-in `node:sqlite` (`DatabaseSync`) so NivasOS runs real relational
 * SQL tables inside `.db` files with zero external database installation:
 *   1. `central_control_plane.db` -> users, OTPs, devices, owners, roles, inquiries
 *   2. `owners/<owner>.db`        -> isolated buildings, flats, bills, receipts, KYC
 */
import { DatabaseSync } from 'node:sqlite';

/** Safely parse a JSON text column from SQLite. */
function fromJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** Open SQLite file with Write-Ahead Logging and foreign keys enabled. */
function openSqliteDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return db;
}

/** Create tables inside `central_control_plane.db` if not already created. */
function ensureCentralSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_info (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      phone_hmac TEXT NOT NULL UNIQUE,
      phone_encrypted TEXT NOT NULL,
      phone_masked TEXT NOT NULL,
      display_name TEXT NOT NULL,
      email_masked TEXT,
      password_hash TEXT,
      mpin_hash TEXT,
      status TEXT NOT NULL DEFAULT 'active'
    );

    CREATE TABLE IF NOT EXISTS otp_challenges (
      id TEXT PRIMARY KEY,
      phone_hmac TEXT NOT NULL,
      otp_hash TEXT NOT NULL,
      channel TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      consumed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS trusted_devices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      device_label TEXT NOT NULL,
      is_trusted INTEGER NOT NULL DEFAULT 1,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS owners_registry (
      owner_id TEXT PRIMARY KEY,
      primary_user_id TEXT NOT NULL,
      business_name TEXT NOT NULL,
      db_name TEXT NOT NULL,
      db_host TEXT NOT NULL,
      storage_prefix TEXT NOT NULL,
      provisioning_status TEXT NOT NULL DEFAULT 'ready',
      schema_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_assignments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      building_id TEXT,
      room_id TEXT,
      role TEXT NOT NULL,
      is_head_of_family INTEGER NOT NULL DEFAULT 0,
      invite_code_hash TEXT,
      invite_code_plain_hint TEXT,
      status TEXT NOT NULL DEFAULT 'active'
    );

    -- Customer flat inquiries routed ONLY to Operator (Owner number stays private)
    CREATE TABLE IF NOT EXISTS property_inquiries (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      building_id TEXT NOT NULL,
      room_id TEXT NOT NULL,
      room_number TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone_encrypted TEXT NOT NULL,
      customer_phone_masked TEXT NOT NULL,
      message TEXT,
      preferred_move_in TEXT,
      status TEXT NOT NULL DEFAULT 'new',
      operator_notes TEXT,
      linked_tenancy_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

/** Create tables inside an Owner's isolated `.db` file. */
function ensureOwnerSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_info (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS buildings (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      total_floors INTEGER NOT NULL DEFAULT 1,
      flats_per_floor INTEGER NOT NULL DEFAULT 1,
      selected_unit_types_json TEXT NOT NULL,
      water_split_rule TEXT NOT NULL DEFAULT 'equal_occupied',
      latitude REAL,
      longitude REAL,
      nearby_json TEXT,
      amenities_json TEXT,
      photos_json TEXT,
      tank_clean_interval_days INTEGER DEFAULT 90,
      last_tank_clean_date TEXT,
      last_filter_service_date TEXT
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      building_id TEXT NOT NULL,
      room_number TEXT NOT NULL,
      floor_number INTEGER NOT NULL DEFAULT 1,
      unit_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'vacant',
      is_listed INTEGER NOT NULL DEFAULT 1,
      amenities_json TEXT,
      photos_json TEXT
    );

    CREATE TABLE IF NOT EXISTS tenancies (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      head_user_id TEXT NOT NULL,
      head_name TEXT NOT NULL,
      head_phone_masked TEXT NOT NULL,
      move_in_date TEXT NOT NULL,
      move_out_requested_at TEXT,
      move_out_completed_at TEXT,
      rent_cycle_day INTEGER NOT NULL DEFAULT 5,
      lock_in_months INTEGER NOT NULL DEFAULT 6,
      lock_in_end_date TEXT NOT NULL,
      security_deposit REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      invite_code_plain_hint TEXT,
      owner_facilities_json TEXT,
      settlement_summary_json TEXT
    );

    CREATE TABLE IF NOT EXISTS tenancy_terms_versions (
      id TEXT PRIMARY KEY,
      tenancy_id TEXT NOT NULL,
      version_num INTEGER NOT NULL,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      base_rent REAL NOT NULL,
      monthly_maintenance REAL NOT NULL DEFAULT 0,
      electricity_mode TEXT NOT NULL,
      meter_number TEXT,
      last_meter_reading REAL NOT NULL DEFAULT 0,
      fixed_electricity_charge REAL NOT NULL DEFAULT 0,
      per_unit_rate REAL NOT NULL DEFAULT 0,
      watchman_fee_mode TEXT NOT NULL,
      watchman_fee REAL NOT NULL DEFAULT 0,
      pest_control_charge REAL NOT NULL DEFAULT 0,
      water_tanker_split_enabled INTEGER NOT NULL DEFAULT 1,
      change_reason TEXT,
      changed_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS family_members (
      id TEXT PRIMARY KEY,
      tenancy_id TEXT NOT NULL,
      full_name TEXT NOT NULL,
      relation TEXT NOT NULL,
      phone_encrypted TEXT,
      phone_masked TEXT NOT NULL,
      effective_from TEXT NOT NULL,
      effective_to TEXT,
      is_primary_emergency INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS kyc_documents (
      id TEXT PRIMARY KEY,
      tenancy_id TEXT NOT NULL,
      member_name TEXT NOT NULL,
      doc_type TEXT NOT NULL,
      doc_number_encrypted TEXT NOT NULL,
      doc_number_masked TEXT NOT NULL,
      s3_object_key TEXT,
      consent_accepted_at TEXT NOT NULL,
      verified_by_owner_at TEXT,
      purge_after_date TEXT
    );

    CREATE TABLE IF NOT EXISTS handover_checklists (
      id TEXT PRIMARY KEY,
      tenancy_id TEXT NOT NULL,
      phase TEXT NOT NULL,
      bulbs_count INTEGER NOT NULL DEFAULT 0,
      fans_count INTEGER NOT NULL DEFAULT 0,
      hall_paint_color TEXT,
      paint_condition TEXT,
      facilities_json TEXT,
      fixtures_json TEXT,
      photos_json TEXT,
      resident_signature_present INTEGER NOT NULL DEFAULT 0,
      owner_signature_present INTEGER NOT NULL DEFAULT 0,
      resident_signature_hash TEXT,
      signed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS meter_readings (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      tenancy_id TEXT NOT NULL,
      billing_month TEXT NOT NULL,
      reading_type TEXT,
      previous_units REAL NOT NULL DEFAULT 0,
      current_units REAL NOT NULL DEFAULT 0,
      photo_label TEXT,
      photo_key TEXT,
      ai_extracted INTEGER NOT NULL DEFAULT 0,
      captured_by_user_id TEXT,
      captured_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ledger_entries (
      id TEXT PRIMARY KEY,
      tenancy_id TEXT NOT NULL,
      billing_month TEXT NOT NULL,
      entry_type TEXT NOT NULL,
      direction TEXT NOT NULL,
      amount REAL NOT NULL,
      description TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rent_receipts (
      id TEXT PRIMARY KEY,
      receipt_number TEXT NOT NULL UNIQUE,
      tenancy_id TEXT NOT NULL,
      billing_month TEXT NOT NULL,
      resident_name TEXT NOT NULL,
      building_name TEXT NOT NULL,
      room_number TEXT NOT NULL,
      total_paid REAL NOT NULL,
      payment_mode TEXT NOT NULL,
      gateway_ref TEXT NOT NULL,
      issued_at TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL,
      locked INTEGER NOT NULL DEFAULT 1,
      dual_copies_json TEXT,
      issued_by TEXT,
      breakdown_json TEXT
    );

    CREATE TABLE IF NOT EXISTS watchman_daily_logs (
      id TEXT PRIMARY KEY,
      building_id TEXT NOT NULL,
      staff_user_id TEXT NOT NULL,
      staff_name TEXT NOT NULL,
      log_type TEXT NOT NULL,
      notes TEXT,
      tanker_cost REAL NOT NULL DEFAULT 0,
      qr_checkpoint_code TEXT,
      captured_offline_at TEXT NOT NULL,
      synced_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_ratings (
      id TEXT PRIMARY KEY,
      building_id TEXT,
      tenancy_id TEXT NOT NULL,
      room_number TEXT NOT NULL,
      staff_user_id TEXT NOT NULL,
      rating_month TEXT NOT NULL,
      stars INTEGER NOT NULL,
      comment TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      building_id TEXT,
      room_id TEXT,
      tenancy_id TEXT NOT NULL,
      room_number TEXT NOT NULL,
      resident_name TEXT,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      priority TEXT,
      photo_key TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS extra_charges (
      id TEXT PRIMARY KEY,
      building_id TEXT NOT NULL,
      building_name TEXT,
      billing_month TEXT NOT NULL,
      charge_type TEXT NOT NULL,
      title TEXT NOT NULL,
      split_mode TEXT NOT NULL,
      room_id TEXT,
      total_amount REAL NOT NULL,
      total_flats INTEGER NOT NULL DEFAULT 1,
      per_flat_share REAL NOT NULL DEFAULT 0,
      created_by_user_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications_log (
      id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      recipient_masked TEXT NOT NULL,
      template TEXT NOT NULL,
      message TEXT,
      provider TEXT,
      delivered INTEGER NOT NULL DEFAULT 1,
      sent_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

/** Read entire Central Control-Plane SQLite DB into JS objects. */
export function readCentralSqlite(dbPath) {
  const db = openSqliteDb(dbPath);
  try {
    ensureCentralSchema(db);
    return {
      schema: '01_central_control_plane',
      users: db.prepare('SELECT * FROM users').all(),
      otp_challenges: db.prepare('SELECT * FROM otp_challenges').all(),
      trusted_devices: db.prepare('SELECT * FROM trusted_devices').all().map((d) => ({
        ...d,
        is_trusted: Boolean(d.is_trusted)
      })),
      owners_registry: db.prepare('SELECT * FROM owners_registry').all(),
      user_assignments: db.prepare('SELECT * FROM user_assignments').all().map((a) => ({
        ...a,
        is_head_of_family: Boolean(a.is_head_of_family)
      })),
      property_inquiries: db.prepare('SELECT * FROM property_inquiries ORDER BY created_at DESC').all()
    };
  } finally {
    db.close();
  }
}

/** Save Central Control-Plane data inside an atomic SQLite transaction. */
export function saveCentralSqlite(dbPath, data) {
  const db = openSqliteDb(dbPath);
  try {
    ensureCentralSchema(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT OR REPLACE INTO meta_info (key, value) VALUES (?, ?)').run(
        'schema',
        data.schema || '01_central_control_plane'
      );

      db.exec('DELETE FROM users; DELETE FROM otp_challenges; DELETE FROM trusted_devices; DELETE FROM owners_registry; DELETE FROM user_assignments; DELETE FROM property_inquiries;');

      const insUser = db.prepare(`
        INSERT INTO users (id, phone_hmac, phone_encrypted, phone_masked, display_name, email_masked, password_hash, mpin_hash, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const u of data.users || []) {
        insUser.run(
          u.id,
          u.phone_hmac,
          u.phone_encrypted,
          u.phone_masked,
          u.display_name,
          u.email_masked ?? null,
          u.password_hash ?? null,
          u.mpin_hash ?? null,
          u.status || 'active'
        );
      }

      const insOtp = db.prepare(`
        INSERT INTO otp_challenges (id, phone_hmac, otp_hash, channel, attempts, expires_at, consumed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of data.otp_challenges || []) {
        insOtp.run(c.id, c.phone_hmac, c.otp_hash, c.channel, Number(c.attempts || 0), c.expires_at, c.consumed_at ?? null);
      }

      const insDev = db.prepare(`
        INSERT INTO trusted_devices (id, user_id, device_label, is_trusted, last_seen_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const d of data.trusted_devices || []) {
        insDev.run(d.id, d.user_id, d.device_label, d.is_trusted ? 1 : 0, d.last_seen_at, d.revoked_at ?? null);
      }

      const insReg = db.prepare(`
        INSERT INTO owners_registry (owner_id, primary_user_id, business_name, db_name, db_host, storage_prefix, provisioning_status, schema_version, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const o of data.owners_registry || []) {
        insReg.run(
          o.owner_id,
          o.primary_user_id,
          o.business_name,
          o.db_name,
          o.db_host,
          o.storage_prefix,
          o.provisioning_status || 'ready',
          Number(o.schema_version || 1),
          o.created_at
        );
      }

      const insAsg = db.prepare(`
        INSERT INTO user_assignments (id, user_id, owner_id, building_id, room_id, role, is_head_of_family, invite_code_hash, invite_code_plain_hint, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const a of data.user_assignments || []) {
        insAsg.run(
          a.id,
          a.user_id,
          a.owner_id,
          a.building_id ?? null,
          a.room_id ?? null,
          a.role,
          a.is_head_of_family ? 1 : 0,
          a.invite_code_hash ?? null,
          a.invite_code_plain_hint ?? null,
          a.status || 'active'
        );
      }

      const insInq = db.prepare(`
        INSERT INTO property_inquiries (id, owner_id, building_id, room_id, room_number, customer_name, customer_phone_encrypted, customer_phone_masked, message, preferred_move_in, status, operator_notes, linked_tenancy_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const q of data.property_inquiries || []) {
        insInq.run(
          q.id,
          q.owner_id,
          q.building_id,
          q.room_id,
          q.room_number,
          q.customer_name,
          q.customer_phone_encrypted,
          q.customer_phone_masked,
          q.message ?? '',
          q.preferred_move_in ?? '',
          q.status || 'new',
          q.operator_notes ?? '',
          q.linked_tenancy_id ?? null,
          q.created_at,
          q.updated_at || q.created_at
        );
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.close();
  }
}

/** Read an Owner's isolated `.db` SQLite database into JS arrays. */
export function readOwnerSqlite(dbPath) {
  const db = openSqliteDb(dbPath);
  try {
    ensureOwnerSchema(db);
    const metaRows = db.prepare('SELECT key, value FROM meta_info').all();
    const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));

    return {
      schema: '02_owner_tenant_schema',
      owner_id: meta.owner_id || '',
      db_name: meta.db_name || '',
      buildings: db.prepare('SELECT * FROM buildings').all().map((b) => ({
        id: b.id,
        name: b.name,
        address: b.address,
        total_floors: b.total_floors,
        flats_per_floor: b.flats_per_floor,
        selected_unit_types: fromJson(b.selected_unit_types_json, ['1BHK']),
        water_split_rule: b.water_split_rule,
        latitude: b.latitude ?? 12.9716,
        longitude: b.longitude ?? 77.5946,
        nearby: fromJson(b.nearby_json, {}),
        amenities: fromJson(b.amenities_json, []),
        photos: fromJson(b.photos_json, []),
        tank_clean_interval_days: b.tank_clean_interval_days,
        last_tank_clean_date: b.last_tank_clean_date,
        last_filter_service_date: b.last_filter_service_date
      })),
      rooms: db.prepare('SELECT * FROM rooms').all().map((r) => ({
        id: r.id,
        building_id: r.building_id,
        room_number: r.room_number,
        floor_number: r.floor_number,
        unit_type: r.unit_type,
        status: r.status,
        is_listed: Boolean(r.is_listed),
        amenities: fromJson(r.amenities_json, []),
        photos: fromJson(r.photos_json, [])
      })),
      tenancies: db.prepare('SELECT * FROM tenancies').all().map((t) => ({
        id: t.id,
        room_id: t.room_id,
        head_user_id: t.head_user_id,
        head_name: t.head_name,
        head_phone_masked: t.head_phone_masked,
        move_in_date: t.move_in_date,
        move_out_requested_at: t.move_out_requested_at,
        move_out_completed_at: t.move_out_completed_at,
        rent_cycle_day: t.rent_cycle_day,
        lock_in_months: t.lock_in_months,
        lock_in_end_date: t.lock_in_end_date,
        security_deposit: t.security_deposit,
        status: t.status,
        invite_code_plain_hint: t.invite_code_plain_hint,
        owner_facilities: fromJson(t.owner_facilities_json, null),
        settlement_summary: fromJson(t.settlement_summary_json, null)
      })),
      tenancy_terms_versions: db.prepare('SELECT * FROM tenancy_terms_versions').all().map((v) => ({
        ...v,
        water_tanker_split_enabled: Boolean(v.water_tanker_split_enabled)
      })),
      family_members: db.prepare('SELECT * FROM family_members').all().map((f) => ({
        ...f,
        is_primary_emergency: Boolean(f.is_primary_emergency)
      })),
      kyc_documents: db.prepare('SELECT * FROM kyc_documents').all(),
      handover_checklists: db.prepare('SELECT * FROM handover_checklists').all().map((h) => ({
        id: h.id,
        tenancy_id: h.tenancy_id,
        phase: h.phase,
        bulbs_count: h.bulbs_count,
        fans_count: h.fans_count,
        hall_paint_color: h.hall_paint_color,
        paint_condition: h.paint_condition,
        facilities: fromJson(h.facilities_json, null),
        fixtures: fromJson(h.fixtures_json, []),
        photos: fromJson(h.photos_json, []),
        resident_signature_present: Boolean(h.resident_signature_present),
        owner_signature_present: Boolean(h.owner_signature_present),
        resident_signature_hash: h.resident_signature_hash,
        signed_at: h.signed_at
      })),
      meter_readings: db.prepare('SELECT * FROM meter_readings').all().map((m) => ({
        ...m,
        ai_extracted: Boolean(m.ai_extracted)
      })),
      ledger_entries: db.prepare('SELECT * FROM ledger_entries').all(),
      rent_receipts: db.prepare('SELECT * FROM rent_receipts').all().map((r) => ({
        id: r.id,
        receipt_number: r.receipt_number,
        tenancy_id: r.tenancy_id,
        billing_month: r.billing_month,
        resident_name: r.resident_name,
        building_name: r.building_name,
        room_number: r.room_number,
        total_paid: r.total_paid,
        payment_mode: r.payment_mode,
        gateway_ref: r.gateway_ref,
        issued_at: r.issued_at,
        payload_sha256: r.payload_sha256,
        locked: Boolean(r.locked),
        dual_copies: fromJson(r.dual_copies_json, ['owner_copy', 'resident_copy']),
        issued_by: r.issued_by,
        ...(r.breakdown_json ? { breakdown: fromJson(r.breakdown_json, undefined) } : {})
      })),
      watchman_daily_logs: db.prepare('SELECT * FROM watchman_daily_logs').all(),
      staff_ratings: db.prepare('SELECT * FROM staff_ratings').all(),
      tickets: db.prepare('SELECT * FROM tickets').all(),
      extra_charges: db.prepare('SELECT * FROM extra_charges').all(),
      notifications_log: db.prepare('SELECT * FROM notifications_log').all().map((n) => ({
        ...n,
        delivered: Boolean(n.delivered)
      })),
      audit_logs: db.prepare('SELECT * FROM audit_logs').all()
    };
  } finally {
    db.close();
  }
}

/** Save an Owner's isolated `.db` file inside an atomic SQLite transaction. */
export function saveOwnerSqlite(dbPath, tenantDb) {
  const db = openSqliteDb(dbPath);
  try {
    ensureOwnerSchema(db);
    db.exec('BEGIN IMMEDIATE');
    try {
      const setMeta = db.prepare('INSERT OR REPLACE INTO meta_info (key, value) VALUES (?, ?)');
      setMeta.run('owner_id', tenantDb.owner_id || '');
      setMeta.run('db_name', tenantDb.db_name || '');

      const tables = [
        'buildings', 'rooms', 'tenancies', 'tenancy_terms_versions', 'family_members',
        'kyc_documents', 'handover_checklists', 'meter_readings', 'ledger_entries',
        'rent_receipts', 'watchman_daily_logs', 'staff_ratings', 'tickets',
        'extra_charges', 'notifications_log', 'audit_logs'
      ];
      for (const tbl of tables) {
        db.exec(`DELETE FROM ${tbl}`);
      }

      const insBld = db.prepare(`
        INSERT INTO buildings (id, name, address, total_floors, flats_per_floor, selected_unit_types_json, water_split_rule, latitude, longitude, nearby_json, amenities_json, photos_json, tank_clean_interval_days, last_tank_clean_date, last_filter_service_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const b of tenantDb.buildings || []) {
        insBld.run(
          b.id, b.name, b.address, Number(b.total_floors || 1), Number(b.flats_per_floor || 1),
          JSON.stringify(b.selected_unit_types || ['1BHK']), b.water_split_rule || 'equal_occupied',
          b.latitude ?? 12.9716, b.longitude ?? 77.5946,
          JSON.stringify(b.nearby || {}), JSON.stringify(b.amenities || []), JSON.stringify(b.photos || []),
          Number(b.tank_clean_interval_days || 90), b.last_tank_clean_date ?? null, b.last_filter_service_date ?? null
        );
      }

      const insRoom = db.prepare(`
        INSERT INTO rooms (id, building_id, room_number, floor_number, unit_type, status, is_listed, amenities_json, photos_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of tenantDb.rooms || []) {
        insRoom.run(
          r.id, r.building_id, r.room_number, Number(r.floor_number || 1),
          r.unit_type || '1BHK', r.status || 'vacant', r.is_listed === false ? 0 : 1,
          JSON.stringify(r.amenities || []), JSON.stringify(r.photos || [])
        );
      }

      const insTen = db.prepare(`
        INSERT INTO tenancies (id, room_id, head_user_id, head_name, head_phone_masked, move_in_date, move_out_requested_at, move_out_completed_at, rent_cycle_day, lock_in_months, lock_in_end_date, security_deposit, status, invite_code_plain_hint, owner_facilities_json, settlement_summary_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const t of tenantDb.tenancies || []) {
        insTen.run(
          t.id, t.room_id, t.head_user_id, t.head_name, t.head_phone_masked,
          t.move_in_date, t.move_out_requested_at ?? null, t.move_out_completed_at ?? null,
          Number(t.rent_cycle_day || 5), Number(t.lock_in_months ?? 6), t.lock_in_end_date,
          Number(t.security_deposit || 0), t.status, t.invite_code_plain_hint ?? null,
          t.owner_facilities ? JSON.stringify(t.owner_facilities) : null,
          t.settlement_summary ? JSON.stringify(t.settlement_summary) : null
        );
      }

      const insVer = db.prepare(`
        INSERT INTO tenancy_terms_versions (id, tenancy_id, version_num, effective_from, effective_to, base_rent, monthly_maintenance, electricity_mode, meter_number, last_meter_reading, fixed_electricity_charge, per_unit_rate, watchman_fee_mode, watchman_fee, pest_control_charge, water_tanker_split_enabled, change_reason, changed_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const v of tenantDb.tenancy_terms_versions || []) {
        insVer.run(
          v.id, v.tenancy_id, Number(v.version_num || 1), v.effective_from, v.effective_to ?? null,
          Number(v.base_rent || 0), Number(v.monthly_maintenance || 0), v.electricity_mode,
          v.meter_number ?? '', Number(v.last_meter_reading || 0), Number(v.fixed_electricity_charge || 0),
          Number(v.per_unit_rate || 0), v.watchman_fee_mode || 'included', Number(v.watchman_fee || 0),
          Number(v.pest_control_charge || 0), v.water_tanker_split_enabled ? 1 : 0,
          v.change_reason ?? '', v.changed_by ?? v.changed_by_user_id ?? null, v.created_at
        );
      }

      const insFam = db.prepare(`
        INSERT INTO family_members (id, tenancy_id, full_name, relation, phone_encrypted, phone_masked, effective_from, effective_to, is_primary_emergency)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const f of tenantDb.family_members || []) {
        insFam.run(f.id, f.tenancy_id, f.full_name, f.relation, f.phone_encrypted ?? null, f.phone_masked, f.effective_from, f.effective_to ?? null, f.is_primary_emergency ? 1 : 0);
      }

      const insKyc = db.prepare(`
        INSERT INTO kyc_documents (id, tenancy_id, member_name, doc_type, doc_number_encrypted, doc_number_masked, s3_object_key, consent_accepted_at, verified_by_owner_at, purge_after_date)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const k of tenantDb.kyc_documents || []) {
        insKyc.run(k.id, k.tenancy_id, k.member_name, k.doc_type, k.doc_number_encrypted, k.doc_number_masked, k.s3_object_key ?? null, k.consent_accepted_at, k.verified_by_owner_at ?? null, k.purge_after_date ?? null);
      }

      const insHo = db.prepare(`
        INSERT INTO handover_checklists (id, tenancy_id, phase, bulbs_count, fans_count, hall_paint_color, paint_condition, facilities_json, fixtures_json, photos_json, resident_signature_present, owner_signature_present, resident_signature_hash, signed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const h of tenantDb.handover_checklists || []) {
        insHo.run(
          h.id, h.tenancy_id, h.phase, Number(h.bulbs_count || 0), Number(h.fans_count || 0),
          h.hall_paint_color ?? '', h.paint_condition ?? '',
          h.facilities ? JSON.stringify(h.facilities) : null,
          JSON.stringify(h.fixtures || []),
          JSON.stringify(h.photos || []),
          h.resident_signature_present ? 1 : 0,
          h.owner_signature_present ? 1 : 0,
          h.resident_signature_hash ?? null,
          h.signed_at ?? null
        );
      }

      const insMr = db.prepare(`
        INSERT INTO meter_readings (id, room_id, tenancy_id, billing_month, reading_type, previous_units, current_units, photo_label, photo_key, ai_extracted, captured_by_user_id, captured_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of tenantDb.meter_readings || []) {
        insMr.run(m.id, m.room_id, m.tenancy_id, m.billing_month, m.reading_type ?? 'monthly_cycle', Number(m.previous_units || 0), Number(m.current_units || 0), m.photo_label ?? '', m.photo_key ?? null, m.ai_extracted ? 1 : 0, m.captured_by_user_id ?? null, m.captured_at);
      }

      const insLed = db.prepare(`
        INSERT INTO ledger_entries (id, tenancy_id, billing_month, entry_type, direction, amount, description, idempotency_key, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const l of tenantDb.ledger_entries || []) {
        insLed.run(l.id, l.tenancy_id, l.billing_month, l.entry_type, l.direction, Number(l.amount || 0), l.description, l.idempotency_key ?? null, l.created_at);
      }

      const insRcp = db.prepare(`
        INSERT INTO rent_receipts (id, receipt_number, tenancy_id, billing_month, resident_name, building_name, room_number, total_paid, payment_mode, gateway_ref, issued_at, payload_sha256, locked, dual_copies_json, issued_by, breakdown_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of tenantDb.rent_receipts || []) {
        insRcp.run(
          r.id, r.receipt_number, r.tenancy_id, r.billing_month, r.resident_name, r.building_name, r.room_number,
          Number(r.total_paid || 0), r.payment_mode, r.gateway_ref, r.issued_at, r.payload_sha256,
          r.locked === false ? 0 : 1, JSON.stringify(r.dual_copies || ['owner_copy', 'resident_copy']),
          r.issued_by ?? null, r.breakdown !== undefined ? JSON.stringify(r.breakdown) : null
        );
      }

      const insWlog = db.prepare(`
        INSERT INTO watchman_daily_logs (id, building_id, staff_user_id, staff_name, log_type, notes, tanker_cost, qr_checkpoint_code, captured_offline_at, synced_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const w of tenantDb.watchman_daily_logs || []) {
        insWlog.run(w.id, w.building_id, w.staff_user_id, w.staff_name, w.log_type, w.notes ?? '', Number(w.tanker_cost || 0), w.qr_checkpoint_code ?? w.qr_checkpoint ?? '', w.captured_offline_at, w.synced_at);
      }

      const insRate = db.prepare(`
        INSERT INTO staff_ratings (id, building_id, tenancy_id, room_number, staff_user_id, rating_month, stars, comment, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const sr of tenantDb.staff_ratings || []) {
        insRate.run(sr.id, sr.building_id ?? null, sr.tenancy_id, sr.room_number, sr.staff_user_id, sr.rating_month, Number(sr.stars || 5), sr.comment ?? '', sr.created_at);
      }

      const insTkt = db.prepare(`
        INSERT INTO tickets (id, building_id, room_id, tenancy_id, room_number, resident_name, category, title, description, priority, photo_key, status, created_at, resolved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const tk of tenantDb.tickets || []) {
        insTkt.run(tk.id, tk.building_id ?? null, tk.room_id ?? null, tk.tenancy_id, tk.room_number, tk.resident_name ?? null, tk.category, tk.title, tk.description ?? '', tk.priority ?? 'medium', tk.photo_key ?? null, tk.status || 'open', tk.created_at, tk.resolved_at ?? null);
      }

      const insXc = db.prepare(`
        INSERT INTO extra_charges (id, building_id, building_name, billing_month, charge_type, title, split_mode, room_id, total_amount, total_flats, per_flat_share, created_by_user_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of tenantDb.extra_charges || []) {
        insXc.run(c.id, c.building_id, c.building_name ?? '', c.billing_month, c.charge_type, c.title, c.split_mode, c.room_id ?? null, Number(c.total_amount || 0), Number(c.total_flats || 1), Number(c.per_flat_share || 0), c.created_by_user_id ?? null, c.created_at);
      }

      const insNotif = db.prepare(`
        INSERT INTO notifications_log (id, channel, recipient_masked, template, message, provider, delivered, sent_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const n of tenantDb.notifications_log || []) {
        insNotif.run(n.id, n.channel, n.recipient_masked, n.template, n.message ?? n.message_preview ?? '', n.provider ?? '', n.delivered === false ? 0 : 1, n.sent_at ?? n.created_at ?? new Date().toISOString());
      }

      const insAudit = db.prepare(`
        INSERT INTO audit_logs (id, actor_user_id, actor_role, action, resource_type, resource_id, summary, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const al of tenantDb.audit_logs || []) {
        insAudit.run(al.id, al.actor_user_id, al.actor_role, al.action, al.resource_type, al.resource_id, al.summary, al.created_at);
      }

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.close();
  }
}
