# MEC CRM Security, Data Protection & Validation Architecture

This document records the active security, privacy, input validation, and audit controls enforced across **PREMIUM EDUCATIONAL INSTITUTION CRM** (Moi Educational Centre).

## 1. Input Validation & Sanitisation
- **Shared Validation Library (`src/lib/validation.ts`)**: Enforces both client-side real-time validation and authoritative server-side Zod validation across forms and mutating API routes.
- **Structured Format Rules**:
  - Emails: strict format + max 180 chars + lowercase normalisation.
  - Telephone numbers: Kenyan (`07xx`, `01xx`, `+254...`) and E.164 international phone validation.
  - Calendar dates: strict `YYYY-MM-DD` validation (rejecting impossible calendar dates).
  - Monetary values (KES): finite, non-negative, bounded (`0` – `1,000,000,000`).
  - URLs: restricted to public `http://` and `https://` URLs; blocks `javascript:`, `data:`, `file:`, credentials-in-URL, and private/loopback networks.
  - Text hygiene: strips ASCII control characters and rejects active `<script>`, `<iframe>`, `javascript:`, and inline `on*=` markup payloads.
- **CSV Formula Injection Neutralisation**: `safeCsvCell()` guards exported CSV cells starting with `=`, `+`, `-`, `@`, or `\t`.

## 2. File Upload Hardening (`src/server/security/file-guard.ts`)
- **Magic-Byte Verification**: Server inspects actual file headers (`%PDF-`, JPEG, PNG, DOCX/DOC) rather than trusting browser MIME types or extensions.
- **Size & Rate Limits**: Strict 10 MB ceiling per file plus per-IP upload rate limiting (`api_upload`).
- **Malicious Payload & Extension Blocking**: Rejects path traversal, null bytes, dangerous/double extensions (`.php.pdf`, `.exe`, `.html`, `.svg`, `.js`, `.ps1`, etc.), embedded PDF `/JavaScript` / `/Launch` / `/RichMedia` actions, and image script polyglots.
- **Encryption at Rest**: All uploaded student documents and HR candidate documents are encrypted on disk with **AES-256-GCM** (`src/server/crypto/file-crypto.ts`).

## 3. Authentication, Sessions & Access Control
- **Password Hashing**: `crypto.scrypt` (`N=16384`, `r=8`, `p=1`, 64-byte derived key, random 16-byte salt) with `crypto.timingSafeEqual` verification.
- **Password Policy**: New passwords and password changes require 10–128 characters including uppercase, lowercase, number, and special character, rejecting common/institution weak passwords.
- **Brute-Force & Lockout**: Per-account 5-attempt lockout (15 minutes) plus per-IP rate limiting on `/api/auth/login`, `/api/auth/change-password`, and `/api/auth/2fa/verify`.
- **Session Lifecycle (`src/server/auth/session.ts`)**:
  - `HttpOnly`, `Secure` (production), `SameSite=Lax` opaque 256-bit tokens (stored as SHA-256 hashes in PostgreSQL `sessions`).
  - Automatic 30-minute idle expiration and 12-hour absolute expiration.
  - Password changes, role changes, and account deactivations immediately revoke existing active sessions.
  - Suspicious sign-ins (new IP address or sign-in after repeated failures) trigger real-time `security_alert` notifications.
- **MFA (TOTP)**: Optional self-service TOTP 2FA on `/account`; once enabled on any account, sessions cannot access protected pages or APIs until verified via `/api/auth/2fa/verify`.
- **Admin Session Management**: Super Admin (`settings.users_and_system`) can inspect active sessions and revoke any session immediately via `Settings → Users and roles → Active staff sessions` (`/api/settings/sessions`).
- **Role-Based Access Control (RBAC)**: Strict least-privilege isolation across Super Admin, Admin, COO, Communications/ICT Officer, Admissions Liaison Officer, and HR Officer enforced server-side on every page and API route.

## 4. Web & Network Security
- **Security Headers (`next.config.ts`)**: `Strict-Transport-Security` (HSTS), `Content-Security-Policy` (CSP), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, and `Cache-Control: no-store, private` on all `/api/*` responses.
- **CSRF Protection (`src/middleware.ts`)**: Verifies `Origin`, `Referer`, and `Sec-Fetch-Site` on all state-changing requests to authenticated `/api/*` routes, plus payload size ceilings (`2 MB` JSON / `15 MB` multipart).
- **SSRF Protection (`src/server/security/ssrf.ts`)**: Blocks loopback, RFC-1918 private IPs, link-local cloud metadata (`169.254.169.254`), and `.local`/`.internal` hostnames on mail server and external URL inputs.
- **Webhook & Integration Security**:
  - Website (`/api/webhooks/website`): `X-MEC-Webhook-Secret` timing-safe validation + rate limit.
  - Meta/Instagram (`/api/webhooks/social`): `X-Hub-Signature-256` HMAC-SHA256 / secret + verify token.
  - LinkedIn (`/api/webhooks/linkedin`): `GET ?challengeCode` HMAC-SHA256 + `X-LI-Signature` HMAC verification.
  - TikTok (`/api/webhooks/tiktok`): `TikTok-Signature` (`t=<ts>,s=<hmac>`) verification + rate limit.
  - Public capture forms (`/enquire`, `/ig`, `/linkedin`, `/tiktok`): rate limits, ALTCHA / honeypot bot traps, and Zod validation.

## 5. Tamper-Resistant Audit Logging & Kenya DPA 2019 Compliance
- **Append-Only Database Triggers**: PostgreSQL triggers (`prevent_mutation`) block `UPDATE`/`DELETE` on `audit_logs`, `consents`, and `activities`.
- **Automatic Credential Redaction (`src/server/services/audit-service.ts`)**: Sensitive keys (`password`, `token`, `secret`, `cookie`, `authorization`, `apiKey`, `totp`, etc.) are automatically replaced with `[REDACTED]` before persisting audit records.
- **Admin Audit Monitoring**: Searchable, filterable, CSV-exportable audit view in `Settings → Audit log` (`/api/settings/audit`), restricted to authorised administrators.
- **Database Isolation & Encryption**: Supabase PostgreSQL 17 with TLS transport, Row Level Security (RLS) locked on all 63 `public` tables (`anon`/`authenticated` PostgREST access revoked), automated cloud backups, and encrypted sensitive applicant health/religion fields and integration credentials (AES-256-GCM).
- **Data Protection Act (Kenya, 2019)**: Dedicated `/privacy` policy, explicit consent ledger (`consents`), configurable data retention period, and `/data-requests` DSAR workflow (access, rectification, erasure).

## 6. Dependency & Known Maintenance Notes
- `npm audit --omit=dev` flags major-version advisories on `exceljs`, `zod` (v3 → v4), `drizzle-orm` (0.41 → 0.45), and `next` (15.5.31 → 16.x). These require scheduled major-version upgrade cycles and regression testing; mitigations (strict server-side input size limits, upload scanning, CSRF middleware, and CSP) are active in production.
