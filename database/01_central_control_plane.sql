-- ============================================================================
-- NivasOS — Central Control-Plane Database (Global Auth & Separate-DB Router)
-- Hosted in India Region (ap-south-1 / asia-south1) inside Private VPC
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Unified Identity Table (phone-based identity decoupled from role)
CREATE TABLE users (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_hmac          BYTEA NOT NULL UNIQUE,          -- Blind index (HMAC-SHA256) for O(1) lookup
    phone_encrypted     BYTEA NOT NULL,                 -- AES-256-GCM encrypted phone number
    phone_masked        VARCHAR(20) NOT NULL,           -- e.g., "+91 ••••••4821"
    display_name        VARCHAR(120) NOT NULL,
    email_encrypted     BYTEA,                          -- Required for Owner 2FA recovery
    mpin_hash           TEXT,                           -- Argon2id hash of 6-digit Owner/Staff MPIN
    passkey_public_key  TEXT,                           -- WebAuthn / Biometric credential
    status              VARCHAR(24) NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'suspended', 'locked')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Hashed OTP Challenges (never plaintext; rate-limited in Redis + DB audit)
CREATE TABLE otp_challenges (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_hmac          BYTEA NOT NULL,
    otp_hash            TEXT NOT NULL,
    channel             VARCHAR(16) NOT NULL CHECK (channel IN ('whatsapp', 'sms')),
    attempts            SMALLINT NOT NULL DEFAULT 0,
    max_attempts        SMALLINT NOT NULL DEFAULT 3,
    ip_hash             BYTEA NOT NULL,
    expires_at          TIMESTAMPTZ NOT NULL,
    consumed_at         TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_otp_phone_active ON otp_challenges (phone_hmac, expires_at) WHERE consumed_at IS NULL;

-- 3. Rotating Refresh Tokens & Device Trust
CREATE TABLE trusted_devices (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_fingerprint  TEXT NOT NULL,
    device_label        VARCHAR(120) NOT NULL,          -- e.g., "Chrome on Windows 11"
    token_family_id     UUID NOT NULL,
    refresh_token_hash  TEXT NOT NULL,
    is_trusted          BOOLEAN NOT NULL DEFAULT FALSE,
    last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_trusted_devices_user ON trusted_devices (user_id) WHERE revoked_at IS NULL;

-- 4. Separate-Database-per-Owner Registry
CREATE TABLE owners_registry (
    owner_id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    primary_user_id          UUID NOT NULL REFERENCES users(id),
    business_name            VARCHAR(160) NOT NULL,
    db_host                  TEXT NOT NULL,
    db_name                  VARCHAR(100) NOT NULL UNIQUE,  -- e.g., "nivas_owner_9f3a1c"
    db_credentials_encrypted BYTEA NOT NULL,                -- KMS envelope-encrypted DSN/secret
    kms_key_id               TEXT NOT NULL,
    storage_prefix           VARCHAR(120) NOT NULL UNIQUE,  -- S3/R2 prefix: "vault/owner_<id>/"
    provisioning_status      VARCHAR(24) NOT NULL DEFAULT 'ready'
                             CHECK (provisioning_status IN ('provisioning', 'ready', 'migrating', 'suspended')),
    schema_version           INTEGER NOT NULL DEFAULT 1,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Cross-Tenant Role & Workspace Routing (One App for Owners, Residents & Staff)
CREATE TABLE user_assignments (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    owner_id            UUID NOT NULL REFERENCES owners_registry(owner_id) ON DELETE CASCADE,
    building_id         UUID,                           -- NULL for Owner (owns all buildings in their DB)
    room_id             UUID,                           -- Populated for Resident
    role                VARCHAR(24) NOT NULL
                        CHECK (role IN ('owner', 'resident', 'watchman', 'cleaner')),
    is_head_of_family   BOOLEAN NOT NULL DEFAULT FALSE,
    invite_code_hash    TEXT,                           -- 4-digit Room Join Verification Code
    status              VARCHAR(24) NOT NULL DEFAULT 'pending_kyc'
                        CHECK (status IN ('pending_kyc', 'active', 'moved_out', 'revoked')),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, owner_id, building_id, room_id, role)
);
CREATE INDEX idx_assignments_user ON user_assignments (user_id, status);
CREATE INDEX idx_assignments_owner ON user_assignments (owner_id, role);
