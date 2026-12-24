# NivasOS — Multi-Tenant Residential Rental & Property Management System

A production-architected, multi-tenant web + mobile-ready PWA built for **Property Owners**, **Residents**, and **Watchmen / Cleaning Staff** with **separate isolated databases per owner**.

## Project Structure
- `database/01_central_control_plane.sql` — PostgreSQL schema for Global Auth, OTP Challenges, Trusted Devices, Owners DB Registry, and User Workspace Routing.
- `database/02_owner_tenant_schema.sql` — PostgreSQL schema provisioned once per Owner (Buildings, Rooms, Effective-Date Tenancy Versions, Encrypted KYC Vault, Digital Handover, Meter Readings, Append-Only Ledger, Locked SHA-256 Receipts, Watchman Logs, Tickets, Audit Trail).
- `docs/ARCHITECTURE.md` — Cloud, DPDP KYC security, and separate-DB routing architecture.
- `server/` — Zero-dependency Node.js backend (`env.mjs`, `crypto.mjs`, `db-router.mjs`, `billing.mjs`, `pdf.mjs`, `providers.mjs`, `index.mjs`).
- `public/` — Unified multi-role aesthetic PWA (`index.html`, `styles.css`, `icons.js`, `app.js`, `manifest.webmanifest`).
- `data/` — Local persistent separate-DB storage (`central_control_plane.json` + `owners/nivas_owner_*.json`), auto-seeded on first boot.
- `Dockerfile`, `docker-compose.yml`, `.env.example` — Production container & PostgreSQL control-plane deployment setup.

## Run Locally
```powershell
cd C:\Users\hp0302tx\.gemini\antigravity\scratch\nivas-os
npm start
```
Then open `http://127.0.0.1:3080` in your browser.

## Production Deployment (Docker / Node)
```powershell
copy .env.example .env
# Replace NIVAS_MASTER_KEY, NIVAS_HMAC_KEY, NIVAS_JWT_SECRET, NIVAS_WEBHOOK_SECRET
docker compose up --build -d
```
Health endpoint: `GET /api/health` • Public receipt verification: `GET /api/public/verify-receipt/:receiptNumber` • Payment webhook: `POST /api/webhooks/payment` (`x-nivas-signature`).

## Run Automated Tests
```powershell
npm test
```

## Demo Accounts (1-Click Login Available on Screen)
- **Owner A (Skyline Residency DB):** `9820011001` • OTP `482910` • MPIN `246810`
- **Owner B (Palm Grove DB — Isolated):** `9845022002` • OTP `482910` • MPIN `135790`
- **Resident (Room 102 Active):** `9876543210` • OTP `482910`
- **New Resident Onboarding (Room 202):** `9988776655` • OTP `482910` • Room Code `4829`
- **Watchman / Cleaning Staff:** `9123456789` • OTP `482910`
