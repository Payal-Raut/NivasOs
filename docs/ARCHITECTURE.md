# NivasOS — Production Architecture & Security Blueprint

## 1. Siloed Multi-Tenant Model (Separate Database per Owner)
NivasOS uses **one unified codebase** serving **Owners**, **Residents**, and **Watchmen/Cleaning Staff**, backed by a **two-tier database architecture**:

1. **Central Control-Plane DB (`01_central_control_plane.sql`):**
   - Stores phone identity (`phone_hmac` blind index + `phone_encrypted`), hashed OTP challenges, trusted device refresh token families, `owners_registry` (encrypted DB connection strings), and `user_assignments`.
   - When any user logs in with OTP, the API resolves their `owner_id` and `role` from `user_assignments` and routes queries strictly to that Owner's isolated database.
2. **Owner Tenant DB (`02_owner_tenant_schema.sql`):**
   - Provisioned automatically per owner (`nivas_owner_<id>`).
   - Physically isolates buildings, rooms, tenancies, effective-date rule versions, KYC vault pointers, meter readings, immutable financial ledger, SHA-256 locked receipts, watchman logs, and tickets.

## 2. Security & Compliance Controls
- **Tiered Role Auth:**
  - *Owners:* Phone OTP + Email/Recovery + 6-digit App MPIN / Biometric passkey + Step-up check for unmasked KYC, payout changes, and lock-in overrides.
  - *Residents:* Phone OTP + 4-digit Room Join Verification Code (prevents wrong-number typos during onboarding).
  - *Watchmen/Staff:* Phone OTP + Owner-revocable device lock + Offline PIN.
- **DPDP & KYC Protection:** Aadhaar/PAN numbers stored encrypted (AES-256-GCM) with masked previews (`XXXX-XXXX-4912`); raw documents reside in private KMS-encrypted S3/R2 buckets (`vault/owner_<id>/kyc/`) served only via 60-second signed URLs with dynamic owner watermarks and scheduled post-move-out purge dates.
- **Financial Integrity:** All amounts stored in **Paise (`BIGINT`)** inside an append-only `ledger_entries` table (`UPDATE`/`DELETE` revoked). Locked dual PDF receipts embed a deterministic **SHA-256 payload hash** and QR verification ID.
- **Idempotent Automation:** The *3-days-before rent cycle* job uses deterministic `idempotency_key` (`tenancy_id:YYYY-MM:entry_type`) so retries never double-bill or double-send WhatsApp/SMS alerts.
