import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  encryptField,
  hashSecret,
  hmacBlindIndex,
  maskDocNumber,
  maskPhone,
  sha256Hex
} from './crypto.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', 'data');

function getStoragePaths() {
  const dataDir = process.env.NIVAS_DATA_DIR
    ? path.resolve(process.env.NIVAS_DATA_DIR)
    : DEFAULT_DATA_DIR;
  return {
    dataDir,
    ownersDir: path.join(dataDir, 'owners'),
    centralPath: path.join(dataDir, 'central_control_plane.json')
  };
}

function ensureDirs() {
  const { dataDir, ownersDir } = getStoragePaths();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(ownersDir, { recursive: true });
}

function writeJsonAtomic(filePath, data) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function createInitialSeed() {
  const ownerAId = 'owner_skyline';
  const ownerBId = 'owner_palmgrove';

  const userOwnerA = {
    id: 'usr_owner_meera',
    phone_hmac: hmacBlindIndex('9820011001'),
    phone_encrypted: encryptField('9820011001'),
    phone_masked: maskPhone('9820011001'),
    display_name: 'Meera Sharma',
    email_masked: 'me***@skylineresidency.in',
    mpin_hash: hashSecret('246810'),
    status: 'active'
  };

  const userOwnerB = {
    id: 'usr_owner_vikram',
    phone_hmac: hmacBlindIndex('9845022002'),
    phone_encrypted: encryptField('9845022002'),
    phone_masked: maskPhone('9845022002'),
    display_name: 'Vikram Nair',
    email_masked: 'vi***@palmgrove.in',
    mpin_hash: hashSecret('135790'),
    status: 'active'
  };

  const userResidentRiya = {
    id: 'usr_res_riya',
    phone_hmac: hmacBlindIndex('9876543210'),
    phone_encrypted: encryptField('9876543210'),
    phone_masked: maskPhone('9876543210'),
    display_name: 'Riya Verma',
    mpin_hash: null,
    status: 'active'
  };

  const userResidentArjun = {
    id: 'usr_res_arjun',
    phone_hmac: hmacBlindIndex('9988776655'),
    phone_encrypted: encryptField('9988776655'),
    phone_masked: maskPhone('9988776655'),
    display_name: 'Arjun Mehta',
    mpin_hash: null,
    status: 'active'
  };

  const userResidentKabir = {
    id: 'usr_res_kabir',
    phone_hmac: hmacBlindIndex('9765432109'),
    phone_encrypted: encryptField('9765432109'),
    phone_masked: maskPhone('9765432109'),
    display_name: 'Kabir Joshi',
    mpin_hash: null,
    status: 'active'
  };

  const userWatchmanRamesh = {
    id: 'usr_staff_ramesh',
    phone_hmac: hmacBlindIndex('9123456789'),
    phone_encrypted: encryptField('9123456789'),
    phone_masked: maskPhone('9123456789'),
    display_name: 'Ramesh Kumar',
    mpin_hash: hashSecret('1122'),
    status: 'active'
  };

  const centralControlPlane = {
    schema: '01_central_control_plane',
    users: [userOwnerA, userOwnerB, userResidentRiya, userResidentArjun, userResidentKabir, userWatchmanRamesh],
    otp_challenges: [],
    trusted_devices: [
      {
        id: 'dev_meera_1',
        user_id: userOwnerA.id,
        device_label: 'Chrome on Windows 11 • Bengaluru',
        is_trusted: true,
        last_seen_at: '2026-12-14T11:30:00.000Z',
        revoked_at: null
      },
      {
        id: 'dev_ramesh_1',
        user_id: userWatchmanRamesh.id,
        device_label: 'Redmi Note 13 • Gate Security Phone',
        is_trusted: true,
        last_seen_at: '2026-12-14T10:15:00.000Z',
        revoked_at: null
      }
    ],
    owners_registry: [
      {
        owner_id: ownerAId,
        primary_user_id: userOwnerA.id,
        business_name: 'Skyline Residency & Annex',
        db_name: 'nivas_owner_skyline.json',
        db_host: 'ap-south-1-rds-priv-01.internal',
        storage_prefix: 'vault/owner_skyline/',
        provisioning_status: 'ready',
        schema_version: 1,
        created_at: '2026-01-10T09:00:00.000Z'
      },
      {
        owner_id: ownerBId,
        primary_user_id: userOwnerB.id,
        business_name: 'Palm Grove Suites',
        db_name: 'nivas_owner_palmgrove.json',
        db_host: 'ap-south-1-rds-priv-02.internal',
        storage_prefix: 'vault/owner_palmgrove/',
        provisioning_status: 'ready',
        schema_version: 1,
        created_at: '2026-03-04T09:00:00.000Z'
      }
    ],
    user_assignments: [
      {
        id: 'asg_1',
        user_id: userOwnerA.id,
        owner_id: ownerAId,
        building_id: null,
        room_id: null,
        role: 'owner',
        is_head_of_family: false,
        invite_code_hash: null,
        status: 'active'
      },
      {
        id: 'asg_2',
        user_id: userOwnerB.id,
        owner_id: ownerBId,
        building_id: null,
        room_id: null,
        role: 'owner',
        is_head_of_family: false,
        invite_code_hash: null,
        status: 'active'
      },
      {
        id: 'asg_3',
        user_id: userResidentRiya.id,
        owner_id: ownerAId,
        building_id: 'bld_skyline_1',
        room_id: 'rm_102',
        role: 'resident',
        is_head_of_family: true,
        invite_code_hash: hashSecret('1020'),
        status: 'active'
      },
      {
        id: 'asg_4',
        user_id: userResidentArjun.id,
        owner_id: ownerAId,
        building_id: 'bld_skyline_1',
        room_id: 'rm_202',
        role: 'resident',
        is_head_of_family: true,
        invite_code_hash: hashSecret('4829'),
        status: 'pending_kyc'
      },
      {
        id: 'asg_5',
        user_id: userResidentKabir.id,
        owner_id: ownerAId,
        building_id: 'bld_skyline_1',
        room_id: 'rm_201',
        role: 'resident',
        is_head_of_family: true,
        invite_code_hash: hashSecret('2010'),
        status: 'active'
      },
      {
        id: 'asg_6',
        user_id: userWatchmanRamesh.id,
        owner_id: ownerAId,
        building_id: 'bld_skyline_1',
        room_id: null,
        role: 'watchman',
        is_head_of_family: false,
        invite_code_hash: null,
        status: 'active'
      },
      {
        id: 'asg_7',
        user_id: userResidentRiya.id,
        owner_id: ownerBId,
        building_id: 'bld_palm_1',
        room_id: 'rm_pg_101',
        role: 'resident',
        is_head_of_family: true,
        invite_code_hash: hashSecret('9911'),
        status: 'active'
      }
    ]
  };

  // Dedicated Tenant Database for Owner A (Skyline Residency)
  const receipt1Payload = {
    receipt_number: 'NV-202611-102-101',
    tenancy_id: 'ten_102',
    building_name: 'Skyline Residency',
    room_number: '102',
    resident_name: 'Riya Verma',
    billing_month: '2026-11',
    total_paid: 19480,
    payment_mode: 'upi_gateway',
    gateway_ref: 'UPI/4328910042',
    issued_at: '2026-11-05T10:22:00.000Z'
  };

  const ownerADb = {
    schema: '02_owner_tenant_schema',
    owner_id: ownerAId,
    db_name: 'nivas_owner_skyline.json',
    buildings: [
      {
        id: 'bld_skyline_1',
        name: 'Skyline Residency',
        address: '14th Cross, Indiranagar, Bengaluru 560038',
        total_floors: 3,
        water_split_rule: 'equal_occupied',
        tank_clean_interval_days: 90,
        last_tank_clean_date: '2026-10-18',
        last_filter_service_date: '2026-11-22'
      },
      {
        id: 'bld_skyline_2',
        name: 'Emerald Annex',
        address: 'HSR Layout Sector 2, Bengaluru 560102',
        total_floors: 2,
        water_split_rule: 'equal_occupied',
        tank_clean_interval_days: 90,
        last_tank_clean_date: '2026-11-02',
        last_filter_service_date: '2026-12-01'
      }
    ],
    rooms: [
      { id: 'rm_101', building_id: 'bld_skyline_1', room_number: '101', floor_number: 1, unit_type: '2BHK', status: 'occupied' },
      { id: 'rm_102', building_id: 'bld_skyline_1', room_number: '102', floor_number: 1, unit_type: '2BHK', status: 'occupied' },
      { id: 'rm_201', building_id: 'bld_skyline_1', room_number: '201', floor_number: 2, unit_type: '1BHK', status: 'occupied' },
      { id: 'rm_202', building_id: 'bld_skyline_1', room_number: '202', floor_number: 2, unit_type: '1BHK', status: 'occupied' },
      { id: 'rm_301', building_id: 'bld_skyline_1', room_number: '301', floor_number: 3, unit_type: '2BHK', status: 'notice_period' },
      { id: 'rm_302', building_id: 'bld_skyline_1', room_number: '302', floor_number: 3, unit_type: '1BHK', status: 'vacant' },
      { id: 'rm_a101', building_id: 'bld_skyline_2', room_number: 'A-101', floor_number: 1, unit_type: '1BHK', status: 'occupied' },
      { id: 'rm_a102', building_id: 'bld_skyline_2', room_number: 'A-102', floor_number: 1, unit_type: '1BHK', status: 'vacant' }
    ],
    tenancies: [
      {
        id: 'ten_101',
        room_id: 'rm_101',
        head_user_id: 'usr_res_sneha',
        head_name: 'Sneha Kulkarni',
        head_phone_masked: '+91 ••••••7721',
        move_in_date: '2026-04-01',
        rent_cycle_day: 5,
        lock_in_months: 12,
        lock_in_end_date: '2027-04-01',
        security_deposit: 45000,
        status: 'active',
        invite_code_plain_hint: '1010'
      },
      {
        id: 'ten_102',
        room_id: 'rm_102',
        head_user_id: userResidentRiya.id,
        head_name: 'Riya Verma',
        head_phone_masked: userResidentRiya.phone_masked,
        move_in_date: '2026-05-10',
        rent_cycle_day: 17,
        lock_in_months: 12,
        lock_in_end_date: '2027-05-10',
        security_deposit: 40000,
        status: 'active',
        invite_code_plain_hint: '1020'
      },
      {
        id: 'ten_201',
        room_id: 'rm_201',
        head_user_id: userResidentKabir.id,
        head_name: 'Kabir Joshi',
        head_phone_masked: userResidentKabir.phone_masked,
        move_in_date: '2026-03-01',
        rent_cycle_day: 5,
        lock_in_months: 6,
        lock_in_end_date: '2026-09-01',
        security_deposit: 30000,
        status: 'active',
        invite_code_plain_hint: '2010'
      },
      {
        id: 'ten_202',
        room_id: 'rm_202',
        head_user_id: userResidentArjun.id,
        head_name: 'Arjun Mehta',
        head_phone_masked: userResidentArjun.phone_masked,
        move_in_date: '2026-12-14',
        rent_cycle_day: 14,
        lock_in_months: 6,
        lock_in_end_date: '2027-06-14',
        security_deposit: 28000,
        status: 'onboarding',
        invite_code_plain_hint: '4829'
      },
      {
        id: 'ten_301',
        room_id: 'rm_301',
        head_user_id: 'usr_res_dev',
        head_name: 'Devansh Patel',
        head_phone_masked: '+91 ••••••8812',
        move_in_date: '2026-08-01',
        rent_cycle_day: 1,
        lock_in_months: 6,
        lock_in_end_date: '2027-02-01',
        security_deposit: 44000,
        status: 'notice',
        invite_code_plain_hint: '3010'
      },
      {
        id: 'ten_a101',
        room_id: 'rm_a101',
        head_user_id: 'usr_res_ananya',
        head_name: 'Ananya Iyer',
        head_phone_masked: '+91 ••••••3319',
        move_in_date: '2026-06-01',
        rent_cycle_day: 5,
        lock_in_months: 12,
        lock_in_end_date: '2027-06-01',
        security_deposit: 32000,
        status: 'active',
        invite_code_plain_hint: '1101'
      }
    ],
    tenancy_terms_versions: [
      {
        id: 'ver_101_1',
        tenancy_id: 'ten_101',
        version_num: 1,
        effective_from: '2026-04-01',
        effective_to: null,
        base_rent: 21000,
        electricity_mode: 'not_included',
        meter_number: 'MTR-SKY-101',
        last_meter_reading: 2410,
        per_unit_rate: 8,
        fixed_electricity_charge: 0,
        monthly_maintenance: 500,
        watchman_fee_mode: 'included',
        watchman_fee: 0,
        water_tanker_split_enabled: true,
        pest_control_charge: 200,
        changed_by: userOwnerA.id,
        change_reason: 'Initial lease agreement',
        created_at: '2026-04-01T09:00:00.000Z'
      },
      {
        id: 'ver_102_1',
        tenancy_id: 'ten_102',
        version_num: 1,
        effective_from: '2026-05-10',
        effective_to: '2026-10-31',
        base_rent: 17000,
        electricity_mode: 'not_included',
        meter_number: 'MTR-SKY-102',
        last_meter_reading: 1280,
        per_unit_rate: 8,
        fixed_electricity_charge: 0,
        monthly_maintenance: 0,
        watchman_fee_mode: 'extra',
        watchman_fee: 400,
        water_tanker_split_enabled: true,
        pest_control_charge: 0,
        changed_by: userOwnerA.id,
        change_reason: 'Initial move-in tenancy terms',
        created_at: '2026-05-10T09:00:00.000Z'
      },
      {
        id: 'ver_102_2',
        tenancy_id: 'ten_102',
        version_num: 2,
        effective_from: '2026-11-01',
        effective_to: null,
        base_rent: 17500,
        electricity_mode: 'not_included',
        meter_number: 'MTR-SKY-102',
        last_meter_reading: 1400,
        per_unit_rate: 8.5,
        fixed_electricity_charge: 0,
        monthly_maintenance: 0,
        watchman_fee_mode: 'extra',
        watchman_fee: 500,
        water_tanker_split_enabled: true,
        pest_control_charge: 150,
        changed_by: userOwnerA.id,
        change_reason: 'Added quarterly pest control + BESCOM tariff revision',
        created_at: '2026-10-25T11:20:00.000Z'
      },
      {
        id: 'ver_201_1',
        tenancy_id: 'ten_201',
        version_num: 1,
        effective_from: '2026-03-01',
        effective_to: null,
        base_rent: 13500,
        electricity_mode: 'included_in_rent',
        meter_number: '',
        last_meter_reading: 0,
        per_unit_rate: 0,
        fixed_electricity_charge: 0,
        monthly_maintenance: 400,
        watchman_fee_mode: 'included',
        watchman_fee: 0,
        water_tanker_split_enabled: true,
        pest_control_charge: 0,
        changed_by: userOwnerA.id,
        change_reason: 'Initial fixed-utility lease',
        created_at: '2026-03-01T09:00:00.000Z'
      },
      {
        id: 'ver_202_1',
        tenancy_id: 'ten_202',
        version_num: 1,
        effective_from: '2026-12-14',
        effective_to: null,
        base_rent: 14000,
        electricity_mode: 'not_included',
        meter_number: 'MTR-SKY-202',
        last_meter_reading: 890,
        per_unit_rate: 8,
        fixed_electricity_charge: 0,
        monthly_maintenance: 500,
        watchman_fee_mode: 'extra',
        watchman_fee: 400,
        water_tanker_split_enabled: true,
        pest_control_charge: 150,
        changed_by: userOwnerA.id,
        change_reason: 'New onboarding invite',
        created_at: '2026-12-14T08:00:00.000Z'
      },
      {
        id: 'ver_301_1',
        tenancy_id: 'ten_301',
        version_num: 1,
        effective_from: '2026-08-01',
        effective_to: null,
        base_rent: 20000,
        electricity_mode: 'not_included',
        meter_number: 'MTR-SKY-301',
        last_meter_reading: 1840,
        per_unit_rate: 8,
        fixed_electricity_charge: 0,
        monthly_maintenance: 600,
        watchman_fee_mode: 'included',
        watchman_fee: 0,
        water_tanker_split_enabled: true,
        pest_control_charge: 0,
        changed_by: userOwnerA.id,
        change_reason: 'Initial move-in',
        created_at: '2026-08-01T09:00:00.000Z'
      },
      {
        id: 'ver_a101_1',
        tenancy_id: 'ten_a101',
        version_num: 1,
        effective_from: '2026-06-01',
        effective_to: null,
        base_rent: 15000,
        electricity_mode: 'not_included',
        meter_number: 'MTR-EMR-A101',
        last_meter_reading: 520,
        per_unit_rate: 8,
        fixed_electricity_charge: 0,
        monthly_maintenance: 400,
        watchman_fee_mode: 'extra',
        watchman_fee: 350,
        water_tanker_split_enabled: true,
        pest_control_charge: 0,
        changed_by: userOwnerA.id,
        change_reason: 'Initial move-in',
        created_at: '2026-06-01T09:00:00.000Z'
      }
    ],
    family_members: [
      {
        id: 'fam_1',
        tenancy_id: 'ten_102',
        full_name: 'Riya Verma',
        relation: 'Head of Family',
        phone_encrypted: encryptField('9876543210'),
        phone_masked: '+91 ••••••3210',
        effective_from: '2026-05-10'
      },
      {
        id: 'fam_2',
        tenancy_id: 'ten_102',
        full_name: 'Siddharth Verma',
        relation: 'Spouse',
        phone_encrypted: encryptField('9876543211'),
        phone_masked: '+91 ••••••3211',
        effective_from: '2026-05-10'
      }
    ],
    kyc_documents: [
      {
        id: 'kyc_1',
        tenancy_id: 'ten_102',
        member_name: 'Riya Verma',
        doc_type: 'aadhaar',
        doc_number_encrypted: encryptField('5482 9011 4912'),
        doc_number_masked: maskDocNumber('aadhaar', '548290114912'),
        s3_object_key: 'vault/owner_skyline/kyc/ten_102_riya_aadhaar.enc',
        consent_accepted_at: '2026-05-10T10:12:00.000Z',
        verified_by_owner_at: '2026-05-10T11:00:00.000Z',
        purge_after_date: '2027-08-10'
      },
      {
        id: 'kyc_2',
        tenancy_id: 'ten_101',
        member_name: 'Sneha Kulkarni',
        doc_type: 'pan',
        doc_number_encrypted: encryptField('ABCPK7812F'),
        doc_number_masked: maskDocNumber('pan', 'ABCPK7812F'),
        s3_object_key: 'vault/owner_skyline/kyc/ten_101_sneha_pan.enc',
        consent_accepted_at: '2026-04-01T10:12:00.000Z',
        verified_by_owner_at: '2026-04-01T11:00:00.000Z',
        purge_after_date: '2027-07-01'
      }
    ],
    handover_checklists: [
      {
        id: 'ho_102_in',
        tenancy_id: 'ten_102',
        phase: 'move_in',
        bulbs_count: 6,
        fans_count: 3,
        hall_paint_color: 'Warm Alabaster (#F4F1EA)',
        paint_condition: 'Freshly Painted • Zero Scuffs',
        facilities: {
          color_given_by_owner: true,
          pest_control_done: true,
          has_fans: true,
          fans_count: 3,
          has_lights: true,
          lights_count: 6,
          ro_filter: true,
          geyser: true,
          all_switches_working: true
        },
        fixtures: [
          { item: 'LED Bulbs (9W Philips)', count: 6, condition: 'Working' },
          { item: 'Ceiling Fans (Atomberg BLDC)', count: 3, condition: 'Working' },
          { item: 'Geyser (15L Racold)', count: 1, condition: 'Working' }
        ],
        resident_signature_present: true,
        owner_signature_present: true,
        signed_at: '2026-05-10T12:15:00.000Z'
      },
      {
        id: 'ho_301_in',
        tenancy_id: 'ten_301',
        phase: 'move_in',
        bulbs_count: 5,
        fans_count: 3,
        hall_paint_color: 'Ivory Mist (#F7F5EE)',
        paint_condition: 'Freshly Painted',
        fixtures: [
          { item: 'LED Bulbs', count: 5, condition: 'Working' },
          { item: 'Ceiling Fans', count: 3, condition: 'Working' }
        ],
        resident_signature_present: true,
        owner_signature_present: true,
        signed_at: '2026-08-01T11:00:00.000Z'
      }
    ],
    meter_readings: [
      {
        id: 'mr_101_1',
        tenancy_id: 'ten_101',
        room_id: 'rm_101',
        billing_month: '2026-12',
        reading_type: 'monthly_cycle',
        previous_units: 2410,
        current_units: 2545,
        photo_label: 'Meter #101 • 2545.0 kWh',
        captured_by_user_id: userWatchmanRamesh.id,
        captured_at: '2026-12-02T09:15:00.000Z'
      },
      {
        id: 'mr_102_0',
        tenancy_id: 'ten_102',
        room_id: 'rm_102',
        billing_month: '2026-11',
        reading_type: 'monthly_cycle',
        previous_units: 1280,
        current_units: 1400,
        photo_label: 'Meter #102 • 1400.0 kWh',
        captured_by_user_id: userWatchmanRamesh.id,
        captured_at: '2026-11-14T09:30:00.000Z'
      },
      {
        id: 'mr_202_0',
        tenancy_id: 'ten_202',
        room_id: 'rm_202',
        billing_month: '2026-12',
        reading_type: 'move_in',
        previous_units: 890,
        current_units: 890,
        photo_label: 'Move-in Opening Meter • 890.0 kWh',
        captured_by_user_id: userOwnerA.id,
        captured_at: '2026-12-14T08:10:00.000Z'
      },
      {
        id: 'mr_301_1',
        tenancy_id: 'ten_301',
        room_id: 'rm_301',
        billing_month: '2026-12',
        reading_type: 'monthly_cycle',
        previous_units: 1840,
        current_units: 1965,
        photo_label: 'Meter #301 • 1965.0 kWh',
        captured_by_user_id: userWatchmanRamesh.id,
        captured_at: '2026-12-01T08:40:00.000Z'
      }
    ],
    ledger_entries: [
      {
        id: 'led_101_dec_pay',
        tenancy_id: 'ten_101',
        billing_month: '2026-12',
        entry_type: 'payment',
        direction: 'credit',
        amount: 22780,
        description: 'Rent payment via UPI_GATEWAY (UPI/8823110091)',
        idempotency_key: 'pay:ten_101:2026-12:seed',
        created_at: '2026-12-05T10:15:00.000Z'
      },
      {
        id: 'led_102_nov_pay',
        tenancy_id: 'ten_102',
        billing_month: '2026-11',
        entry_type: 'payment',
        direction: 'credit',
        amount: 19480,
        description: 'Rent payment via UPI_GATEWAY (UPI/4328910042)',
        idempotency_key: 'pay:ten_102:2026-11:seed',
        created_at: '2026-11-05T10:22:00.000Z'
      }
    ],
    rent_receipts: [
      {
        id: 'rcpt_102_nov',
        ...receipt1Payload,
        payload_sha256: sha256Hex(receipt1Payload),
        locked: true,
        dual_copies: ['owner_copy', 'resident_copy'],
        issued_by: userOwnerA.id
      }
    ],
    watchman_daily_logs: [
      {
        id: 'wl_1',
        building_id: 'bld_skyline_1',
        staff_user_id: userWatchmanRamesh.id,
        staff_name: 'Ramesh Kumar',
        log_type: 'gate_check',
        notes: 'Morning main gate & basement lock check complete. CCTV green.',
        tanker_cost: 0,
        qr_checkpoint_code: 'QR-SKY-GATE-01',
        captured_offline_at: '2026-12-14T06:30:00.000Z',
        synced_at: '2026-12-14T06:31:00.000Z'
      },
      {
        id: 'wl_2',
        building_id: 'bld_skyline_1',
        staff_user_id: userWatchmanRamesh.id,
        staff_name: 'Ramesh Kumar',
        log_type: 'corridor_clean',
        notes: 'Floor 1, 2, 3 corridors & staircase mopped with disinfectant.',
        tanker_cost: 0,
        qr_checkpoint_code: 'QR-SKY-FL3-03',
        captured_offline_at: '2026-12-14T08:15:00.000Z',
        synced_at: '2026-12-14T08:15:40.000Z'
      },
      {
        id: 'wl_3',
        building_id: 'bld_skyline_1',
        staff_user_id: userWatchmanRamesh.id,
        staff_name: 'Ramesh Kumar',
        log_type: 'tanker_arrival',
        notes: '6,000L Cauvery private water tanker delivered to overhead sump.',
        tanker_cost: 1800,
        qr_checkpoint_code: 'QR-SKY-SUMP-01',
        captured_offline_at: '2026-12-12T15:10:00.000Z',
        synced_at: '2026-12-12T15:12:00.000Z'
      },
      {
        id: 'wl_4',
        building_id: 'bld_skyline_1',
        staff_user_id: userWatchmanRamesh.id,
        staff_name: 'Ramesh Kumar',
        log_type: 'water_filter_service',
        notes: 'Sediment cartridge flushed & TDS checked (84 ppm).',
        tanker_cost: 0,
        qr_checkpoint_code: 'QR-SKY-RO-01',
        captured_offline_at: '2026-11-22T11:00:00.000Z',
        synced_at: '2026-11-22T11:02:00.000Z'
      }
    ],
    staff_ratings: [
      {
        id: 'sr_1',
        building_id: 'bld_skyline_1',
        tenancy_id: 'ten_101',
        room_number: '101',
        staff_user_id: userWatchmanRamesh.id,
        rating_month: '2026-12',
        stars: 5,
        comment: 'Corridors always clean by 8 AM and very helpful with deliveries.',
        created_at: '2026-12-08T18:00:00.000Z'
      },
      {
        id: 'sr_2',
        building_id: 'bld_skyline_1',
        tenancy_id: 'ten_201',
        room_number: '201',
        staff_user_id: userWatchmanRamesh.id,
        rating_month: '2026-12',
        stars: 4,
        comment: 'Quick gate response at night.',
        created_at: '2026-12-10T19:00:00.000Z'
      }
    ],
    extra_charges: [],
    tickets: [
      {
        id: 'tkt_1',
        building_id: 'bld_skyline_1',
        room_id: 'rm_102',
        room_number: '102',
        tenancy_id: 'ten_102',
        resident_name: 'Riya Verma',
        category: 'electrical',
        title: 'Bathroom exhaust fan making humming noise',
        description: 'Fan starts rattling after 2 minutes; MCB did not trip yet.',
        priority: 'medium',
        status: 'in_progress',
        created_at: '2026-12-13T14:20:00.000Z'
      },
      {
        id: 'tkt_2',
        building_id: 'bld_skyline_1',
        room_id: 'rm_201',
        room_number: '201',
        tenancy_id: 'ten_201',
        resident_name: 'Kabir Joshi',
        category: 'water_supply',
        title: 'Low pressure in kitchen tap during morning peak',
        description: 'Pressure drops between 7:30 AM and 8:30 AM.',
        priority: 'high',
        status: 'open',
        created_at: '2026-12-14T07:50:00.000Z'
      },
      {
        id: 'tkt_3',
        building_id: 'bld_skyline_1',
        room_id: 'rm_101',
        room_number: '101',
        tenancy_id: 'ten_101',
        resident_name: 'Sneha Kulkarni',
        category: 'neighbor_dispute',
        title: 'Late-night loud music after 11:30 PM on Floor 2',
        description: 'Request gentle reminder on quiet hours.',
        priority: 'low',
        status: 'resolved',
        created_at: '2026-12-09T23:45:00.000Z'
      }
    ],
    notifications_log: [
      {
        id: 'ntf_1',
        channel: 'whatsapp',
        recipient_masked: '+91 ••••••3210',
        template: '3_DAY_METER_REMINDER',
        message: 'Reminder: Your Skyline Residency Room 102 rent cycle is in 3 days (17th). Watchman Ramesh will capture your meter reading today.',
        sent_at: '2026-12-14T09:00:00.000Z'
      },
      {
        id: 'ntf_2',
        channel: 'whatsapp',
        recipient_masked: '+91 ••••••6655',
        template: 'TENANT_ONBOARD_INVITE',
        message: 'Welcome Arjun! Meera Sharma invited you to Skyline Residency Room 202. Download NivasOS & login with your phone + Room Code 4829.',
        sent_at: '2026-12-14T08:05:00.000Z'
      }
    ],
    audit_logs: [
      {
        id: 'aud_1',
        actor_user_id: userOwnerA.id,
        actor_role: 'owner',
        action: 'TENANCY_TERMS_VERSIONED',
        resource_type: 'tenancy',
        resource_id: 'ten_102',
        summary: 'Room 102 terms updated to v2 effective 2026-11-01 (Historical cycles locked)',
        created_at: '2026-10-25T11:20:00.000Z'
      },
      {
        id: 'aud_2',
        actor_user_id: userOwnerA.id,
        actor_role: 'owner',
        action: 'TENANT_INVITED',
        resource_type: 'tenancy',
        resource_id: 'ten_202',
        summary: 'Invited Arjun Mehta to Room 202 with metered electricity (Opening 890 kWh)',
        created_at: '2026-12-14T08:05:00.000Z'
      }
    ]
  };

  // Completely Separate Tenant Database for Owner B (Palm Grove Suites)
  const ownerBDb = {
    schema: '02_owner_tenant_schema',
    owner_id: ownerBId,
    db_name: 'nivas_owner_palmgrove.json',
    buildings: [
      {
        id: 'bld_palm_1',
        name: 'Palm Grove Suites',
        address: '80 Feet Road, Koramangala 4th Block, Bengaluru',
        total_floors: 2,
        water_split_rule: 'equal_occupied',
        tank_clean_interval_days: 90,
        last_tank_clean_date: '2026-11-15',
        last_filter_service_date: '2026-12-03'
      }
    ],
    rooms: [
      { id: 'rm_pg_101', building_id: 'bld_palm_1', room_number: 'P-101', floor_number: 1, unit_type: 'Studio', status: 'occupied' },
      { id: 'rm_pg_102', building_id: 'bld_palm_1', room_number: 'P-102', floor_number: 1, unit_type: '1BHK', status: 'vacant' },
      { id: 'rm_pg_201', building_id: 'bld_palm_1', room_number: 'P-201', floor_number: 2, unit_type: '1BHK', status: 'occupied' }
    ],
    tenancies: [
      {
        id: 'ten_pg_101',
        room_id: 'rm_pg_101',
        head_user_id: userResidentRiya.id,
        head_name: 'Riya Verma (Studio Workspace)',
        head_phone_masked: userResidentRiya.phone_masked,
        move_in_date: '2026-09-01',
        rent_cycle_day: 1,
        lock_in_months: 6,
        lock_in_end_date: '2027-03-01',
        security_deposit: 25000,
        status: 'active',
        invite_code_plain_hint: '9911'
      },
      {
        id: 'ten_pg_201',
        room_id: 'rm_pg_201',
        head_user_id: 'usr_res_rohan',
        head_name: 'Rohan Desai',
        head_phone_masked: '+91 ••••••5120',
        move_in_date: '2026-07-01',
        rent_cycle_day: 5,
        lock_in_months: 12,
        lock_in_end_date: '2027-07-01',
        security_deposit: 36000,
        status: 'active',
        invite_code_plain_hint: '5120'
      }
    ],
    tenancy_terms_versions: [
      {
        id: 'ver_pg_101_1',
        tenancy_id: 'ten_pg_101',
        version_num: 1,
        effective_from: '2026-09-01',
        effective_to: null,
        base_rent: 12500,
        electricity_mode: 'included_in_rent',
        meter_number: '',
        last_meter_reading: 0,
        per_unit_rate: 0,
        fixed_electricity_charge: 0,
        monthly_maintenance: 300,
        watchman_fee_mode: 'included',
        watchman_fee: 0,
        water_tanker_split_enabled: false,
        pest_control_charge: 0,
        changed_by: userOwnerB.id,
        change_reason: 'Initial studio lease',
        created_at: '2026-09-01T09:00:00.000Z'
      },
      {
        id: 'ver_pg_201_1',
        tenancy_id: 'ten_pg_201',
        version_num: 1,
        effective_from: '2026-07-01',
        effective_to: null,
        base_rent: 16500,
        electricity_mode: 'not_included',
        meter_number: 'MTR-PG-201',
        last_meter_reading: 620,
        per_unit_rate: 8,
        fixed_electricity_charge: 0,
        monthly_maintenance: 500,
        watchman_fee_mode: 'extra',
        watchman_fee: 500,
        water_tanker_split_enabled: true,
        pest_control_charge: 0,
        changed_by: userOwnerB.id,
        change_reason: 'Initial lease',
        created_at: '2026-07-01T09:00:00.000Z'
      }
    ],
    family_members: [],
    kyc_documents: [],
    handover_checklists: [],
    meter_readings: [
      {
        id: 'mr_pg_201_1',
        tenancy_id: 'ten_pg_201',
        room_id: 'rm_pg_201',
        billing_month: '2026-12',
        reading_type: 'monthly_cycle',
        previous_units: 620,
        current_units: 710,
        photo_label: 'Meter #P-201 • 710.0 kWh',
        captured_by_user_id: userOwnerB.id,
        captured_at: '2026-12-03T10:00:00.000Z'
      }
    ],
    ledger_entries: [],
    rent_receipts: [],
    watchman_daily_logs: [
      {
        id: 'wl_pg_1',
        building_id: 'bld_palm_1',
        staff_user_id: 'usr_staff_suresh',
        staff_name: 'Suresh',
        log_type: 'gate_check',
        notes: 'Palm Grove morning gate check complete.',
        tanker_cost: 0,
        qr_checkpoint_code: 'QR-PALM-GATE',
        captured_offline_at: '2026-12-14T07:00:00.000Z',
        synced_at: '2026-12-14T07:01:00.000Z'
      }
    ],
    staff_ratings: [],
    tickets: [],
    extra_charges: [],
    notifications_log: [],
    audit_logs: [
      {
        id: 'aud_pg_1',
        actor_user_id: userOwnerB.id,
        actor_role: 'owner',
        action: 'DB_PROVISIONED',
        resource_type: 'owner_db',
        resource_id: ownerBId,
        summary: 'Isolated database nivas_owner_palmgrove initialized',
        created_at: '2026-03-04T09:00:00.000Z'
      }
    ]
  };

  const { ownersDir, centralPath } = getStoragePaths();
  writeJsonAtomic(centralPath, centralControlPlane);
  writeJsonAtomic(path.join(ownersDir, 'nivas_owner_skyline.json'), ownerADb);
  writeJsonAtomic(path.join(ownersDir, 'nivas_owner_palmgrove.json'), ownerBDb);
}

export function initStorage() {
  ensureDirs();
  const { centralPath } = getStoragePaths();
  if (!fs.existsSync(centralPath)) {
    createInitialSeed();
  }
}

export function readCentralDb() {
  initStorage();
  return readJson(getStoragePaths().centralPath);
}

export function saveCentralDb(db) {
  writeJsonAtomic(getStoragePaths().centralPath, db);
}

export function resolveOwnerDbMeta(ownerId) {
  const central = readCentralDb();
  return central.owners_registry.find((o) => o.owner_id === ownerId) || null;
}

export function readOwnerDb(ownerId) {
  const meta = resolveOwnerDbMeta(ownerId);
  if (!meta) {
    throw new Error(`Owner database not found for ${ownerId}`);
  }
  const dbPath = path.join(getStoragePaths().ownersDir, meta.db_name);
  if (!fs.existsSync(dbPath)) {
    throw new Error(`Isolated tenant DB file missing: ${meta.db_name}`);
  }
  const db = readJson(dbPath);
  if (!Array.isArray(db.extra_charges)) db.extra_charges = [];
  return db;
}

export function saveOwnerDb(ownerId, tenantDb) {
  const meta = resolveOwnerDbMeta(ownerId);
  if (!meta) {
    throw new Error(`Owner database not found for ${ownerId}`);
  }
  const dbPath = path.join(getStoragePaths().ownersDir, meta.db_name);
  writeJsonAtomic(dbPath, tenantDb);
}

export function provisionNewOwnerDb({ userId, businessName }) {
  const central = readCentralDb();
  const shortId = crypto.randomBytes(4).toString('hex');
  const ownerId = `owner_${shortId}`;
  const dbName = `nivas_${ownerId}.json`;

  const registryEntry = {
    owner_id: ownerId,
    primary_user_id: userId,
    business_name: businessName,
    db_name: dbName,
    db_host: 'ap-south-1-rds-priv-auto.internal',
    storage_prefix: `vault/${ownerId}/`,
    provisioning_status: 'ready',
    schema_version: 1,
    created_at: new Date().toISOString()
  };

  central.owners_registry.push(registryEntry);
  central.user_assignments.push({
    id: `asg_${crypto.randomBytes(4).toString('hex')}`,
    user_id: userId,
    owner_id: ownerId,
    building_id: null,
    room_id: null,
    role: 'owner',
    is_head_of_family: false,
    invite_code_hash: null,
    status: 'active'
  });

  const blankOwnerDb = {
    schema: '02_owner_tenant_schema',
    owner_id: ownerId,
    db_name: dbName,
    buildings: [],
    rooms: [],
    tenancies: [],
    tenancy_terms_versions: [],
    family_members: [],
    kyc_documents: [],
    handover_checklists: [],
    meter_readings: [],
    ledger_entries: [],
    rent_receipts: [],
    watchman_daily_logs: [],
    staff_ratings: [],
    tickets: [],
    extra_charges: [],
    notifications_log: [],
    audit_logs: [
      {
        id: crypto.randomUUID(),
        actor_user_id: userId,
        actor_role: 'owner',
        action: 'OWNER_DB_PROVISIONED',
        resource_type: 'owner_db',
        resource_id: ownerId,
        summary: `Provisioned isolated database ${dbName} for ${businessName}`,
        created_at: new Date().toISOString()
      }
    ]
  };

  writeJsonAtomic(path.join(getStoragePaths().ownersDir, dbName), blankOwnerDb);
  saveCentralDb(central);
  return registryEntry;
}

export function getDbIsolationOverview(activeOwnerId) {
  const central = readCentralDb();
  const { ownersDir } = getStoragePaths();
  const files = fs.readdirSync(ownersDir).map((f) => {
    const stat = fs.statSync(path.join(ownersDir, f));
    const reg = central.owners_registry.find((o) => o.db_name === f);
    return {
      db_name: f,
      owner_id: reg?.owner_id || 'unknown',
      business_name: reg?.business_name || 'Isolated Tenant',
      db_host: reg?.db_host || 'private-vpc',
      size_kb: Number((stat.size / 1024).toFixed(1)),
      is_active_session: reg?.owner_id === activeOwnerId,
      access_status: reg?.owner_id === activeOwnerId ? 'UNLOCKED_FOR_SESSION' : 'ISOLATED_NO_ACCESS'
    };
  });
  return files;
}
