-- ============================================================================
-- NivasOS — Dedicated Owner Tenant Database Schema (1 Isolated DB per Owner)
-- Provisioned automatically when a new Owner completes onboarding.
-- All financial amounts stored in PAISE (BIGINT) to prevent floating-point drift.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Properties / Buildings
CREATE TABLE buildings (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name                    VARCHAR(140) NOT NULL,
    address                 TEXT NOT NULL,
    total_floors            SMALLINT NOT NULL DEFAULT 1,
    water_split_rule        VARCHAR(24) NOT NULL DEFAULT 'equal_occupied'
                            CHECK (water_split_rule IN ('equal_occupied', 'per_head')),
    tank_clean_interval_days SMALLINT NOT NULL DEFAULT 90,
    filter_service_days     SMALLINT NOT NULL DEFAULT 60,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Rooms / Units
CREATE TABLE rooms (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    building_id         UUID NOT NULL REFERENCES buildings(id) ON DELETE RESTRICT,
    room_number         VARCHAR(24) NOT NULL,
    floor_number        SMALLINT NOT NULL,
    unit_type           VARCHAR(32) NOT NULL DEFAULT '1BHK',
    status              VARCHAR(24) NOT NULL DEFAULT 'vacant'
                        CHECK (status IN ('vacant', 'occupied', 'notice_period', 'maintenance')),
    UNIQUE (building_id, room_number)
);

-- 3. Tenancies (Core Lease Lifecycle)
CREATE TABLE tenancies (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id                 UUID NOT NULL REFERENCES rooms(id),
    head_user_id            UUID NOT NULL,              -- References Central DB users.id
    head_name               VARCHAR(120) NOT NULL,
    head_phone_masked       VARCHAR(20) NOT NULL,
    move_in_date            DATE NOT NULL,
    rent_cycle_day          SMALLINT NOT NULL CHECK (rent_cycle_day BETWEEN 1 AND 28),
    lock_in_months          SMALLINT NOT NULL DEFAULT 6 CHECK (lock_in_months >= 0),
    lock_in_end_date        DATE NOT NULL,
    security_deposit_paise  BIGINT NOT NULL CHECK (security_deposit_paise >= 0),
    move_out_requested_at   DATE,
    move_out_settled_at     TIMESTAMPTZ,
    lock_in_waived_by_owner BOOLEAN NOT NULL DEFAULT FALSE,
    lock_in_waiver_reason   TEXT,
    status                  VARCHAR(24) NOT NULL DEFAULT 'invited'
                            CHECK (status IN ('invited', 'onboarding', 'active', 'notice', 'moved_out')),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_tenancies_room_active ON tenancies (room_id) WHERE status IN ('invited', 'onboarding', 'active', 'notice');

-- 4. Effective-Date Versioned Tenancy Rules (Protects Historical Billing Cycles)
CREATE TABLE tenancy_terms_versions (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenancy_id                  UUID NOT NULL REFERENCES tenancies(id) ON DELETE CASCADE,
    version_num                 INTEGER NOT NULL,
    effective_from              DATE NOT NULL,
    effective_to                DATE,                   -- NULL = currently active version
    base_rent_paise             BIGINT NOT NULL CHECK (base_rent_paise > 0),
    electricity_mode            VARCHAR(20) NOT NULL CHECK (electricity_mode IN ('metered', 'fixed')),
    per_unit_rate_paise         BIGINT NOT NULL DEFAULT 0,
    fixed_electricity_paise     BIGINT NOT NULL DEFAULT 0,
    watchman_fee_mode           VARCHAR(20) NOT NULL CHECK (watchman_fee_mode IN ('included', 'extra')),
    watchman_fee_paise          BIGINT NOT NULL DEFAULT 0,
    water_tanker_split_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
    pest_control_paise          BIGINT NOT NULL DEFAULT 0,
    changed_by_user_id          UUID NOT NULL,
    change_reason               TEXT NOT NULL,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenancy_id, version_num)
);

-- 5. Family Members (Versioned Effective Dates)
CREATE TABLE family_members (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenancy_id          UUID NOT NULL REFERENCES tenancies(id) ON DELETE CASCADE,
    full_name           VARCHAR(120) NOT NULL,
    relation            VARCHAR(40) NOT NULL,
    phone_encrypted     BYTEA NOT NULL,
    phone_masked        VARCHAR(20) NOT NULL,
    effective_from      DATE NOT NULL DEFAULT CURRENT_DATE,
    effective_to        DATE
);

-- 6. Encrypted KYC Vault References (DPDP Act Compliant)
CREATE TABLE kyc_documents (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenancy_id              UUID NOT NULL REFERENCES tenancies(id) ON DELETE CASCADE,
    member_name             VARCHAR(120) NOT NULL,
    doc_type                VARCHAR(24) NOT NULL CHECK (doc_type IN ('aadhaar', 'pan', 'passport')),
    doc_number_encrypted    BYTEA NOT NULL,
    doc_number_masked       VARCHAR(32) NOT NULL,       -- e.g., "XXXX-XXXX-4912"
    s3_object_key           TEXT NOT NULL,              -- Private S3/R2 key (never public URL)
    consent_accepted_at     TIMESTAMPTZ NOT NULL,
    verified_by_owner_at    TIMESTAMPTZ,
    purge_after_date        DATE NOT NULL
);

-- 7. Digital Move-In & Move-Out Fixture Handover Checklist
CREATE TABLE handover_checklists (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenancy_id              UUID NOT NULL REFERENCES tenancies(id) ON DELETE CASCADE,
    phase                   VARCHAR(16) NOT NULL CHECK (phase IN ('move_in', 'move_out')),
    bulbs_count             SMALLINT NOT NULL DEFAULT 0,
    fans_count              SMALLINT NOT NULL DEFAULT 0,
    hall_paint_color        VARCHAR(60) NOT NULL,
    paint_condition         VARCHAR(32) NOT NULL,
    fixtures_json           JSONB NOT NULL DEFAULT '[]'::jsonb,
    photos_json             JSONB NOT NULL DEFAULT '[]'::jsonb,
    resident_signature_hash TEXT NOT NULL,
    owner_signature_hash    TEXT NOT NULL,
    signed_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenancy_id, phase)
);

-- 8. Meter Readings (Move-In, 3-Days-Before Cycle, Meter Reset, Move-Out)
CREATE TABLE meter_readings (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenancy_id          UUID NOT NULL REFERENCES tenancies(id),
    room_id             UUID NOT NULL REFERENCES rooms(id),
    billing_month       CHAR(7) NOT NULL,               -- "YYYY-MM"
    reading_type        VARCHAR(24) NOT NULL
                        CHECK (reading_type IN ('move_in', 'monthly_cycle', 'meter_reset', 'move_out')),
    previous_units      NUMERIC(10,2) NOT NULL,
    current_units       NUMERIC(10,2) NOT NULL,
    units_consumed      NUMERIC(10,2) GENERATED ALWAYS AS (GREATEST(current_units - previous_units, 0)) STORED,
    photo_s3_key        TEXT NOT NULL,
    captured_by_user_id UUID NOT NULL,
    captured_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Append-Only Immutable Financial Ledger (REVOKE UPDATE, DELETE at DB role level)
CREATE TABLE ledger_entries (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenancy_id          UUID NOT NULL REFERENCES tenancies(id),
    billing_month       CHAR(7) NOT NULL,
    entry_type          VARCHAR(24) NOT NULL
                        CHECK (entry_type IN ('rent', 'electricity', 'watchman', 'water_tanker', 'pest_control', 'payment', 'credit_note', 'deposit_deduction')),
    direction           VARCHAR(8) NOT NULL CHECK (direction IN ('debit', 'credit')),
    amount_paise        BIGINT NOT NULL CHECK (amount_paise > 0),
    description         TEXT NOT NULL,
    idempotency_key     VARCHAR(120) NOT NULL UNIQUE,   -- Prevents duplicate cron billing
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Locked Dual PDF Rent Receipts (Tamper-Proof SHA-256 + QR Verification)
CREATE TABLE rent_receipts (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_number      VARCHAR(40) NOT NULL UNIQUE,    -- e.g., "NV-2026-12-0304"
    tenancy_id          UUID NOT NULL REFERENCES tenancies(id),
    billing_month       CHAR(7) NOT NULL,
    total_paid_paise    BIGINT NOT NULL,
    payment_mode        VARCHAR(24) NOT NULL CHECK (payment_mode IN ('upi_gateway', 'upi_verified', 'cash_verified')),
    gateway_ref         VARCHAR(100),
    payload_sha256      CHAR(64) NOT NULL,              -- Cryptographic integrity proof
    pdf_s3_key          TEXT NOT NULL,
    issued_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. Watchman & Cleaning Staff Daily Field Logs
CREATE TABLE watchman_daily_logs (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    building_id         UUID NOT NULL REFERENCES buildings(id),
    staff_user_id       UUID NOT NULL,
    log_type            VARCHAR(32) NOT NULL
                        CHECK (log_type IN ('corridor_clean', 'gate_check', 'water_tank_clean', 'water_filter_service', 'tanker_arrival')),
    notes               TEXT,
    tanker_cost_paise   BIGINT DEFAULT 0,
    photo_s3_key        TEXT,
    qr_checkpoint_code  VARCHAR(60),
    captured_offline_at TIMESTAMPTZ NOT NULL,
    synced_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. Monthly 1-to-5 Star Resident Staff Ratings
CREATE TABLE staff_ratings (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    building_id         UUID NOT NULL REFERENCES buildings(id),
    tenancy_id          UUID NOT NULL REFERENCES tenancies(id),
    staff_user_id       UUID NOT NULL,
    rating_month        CHAR(7) NOT NULL,
    stars               SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment             TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (tenancy_id, staff_user_id, rating_month)
);

-- 13. Categorized Maintenance & Dispute Tickets
CREATE TABLE tickets (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    building_id         UUID NOT NULL REFERENCES buildings(id),
    room_id             UUID NOT NULL REFERENCES rooms(id),
    tenancy_id          UUID NOT NULL REFERENCES tenancies(id),
    category            VARCHAR(24) NOT NULL
                        CHECK (category IN ('electrical', 'water_supply', 'pest_control', 'neighbor_dispute')),
    title               VARCHAR(160) NOT NULL,
    description         TEXT NOT NULL,
    priority            VARCHAR(16) NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
    status              VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at         TIMESTAMPTZ
);

-- 14. Immutable Security & Change Audit Trail
CREATE TABLE audit_logs (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id       UUID NOT NULL,
    actor_role          VARCHAR(24) NOT NULL,
    action              VARCHAR(64) NOT NULL,
    resource_type       VARCHAR(40) NOT NULL,
    resource_id         UUID,
    old_snapshot_json   JSONB,
    new_snapshot_json   JSONB,
    ip_hash             BYTEA,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
