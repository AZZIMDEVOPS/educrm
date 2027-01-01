# MEC ONE — Contabo VPS Staging Deployment Guide

Target server: Contabo VPS (6 cores, 12 GB RAM, 100 GB SSD, Ubuntu 24.04 LTS). No other applications run on this server.

## 1. Server Preparation (One-Time)

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y docker.io docker-compose-plugin rclone openssl ufw fail2ban
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

## 2. Create Secure Directories & Environment File

Keep `FILE_ENCRYPTION_KEY` strictly in `/etc/mec-one/.env` (`chmod 600`), **outside** the repository and **outside** `/var/mec-one/uploads`.

```bash
sudo mkdir -p /etc/mec-one /var/mec-one/uploads /var/backups/mec-one
sudo chmod 700 /etc/mec-one /var/backups/mec-one
```

Generate secrets locally or on the server, and **immediately store an off-server copy** of `FILE_ENCRYPTION_KEY` and `BACKUP_PASSPHRASE` in the school's encrypted password manager:

```bash
# 32-byte hex keys: run once for FILE_ENCRYPTION_KEY and once for ALTCHA_HMAC_KEY
openssl rand -hex 32

# Strong DB password & backup passphrase
openssl rand -base64 32
```

Create `/etc/mec-one/.env` (`sudo chmod 600 /etc/mec-one/.env`):

```env
STAGING_DOMAIN=staging.mecone.ac.ke
APP_URL=https://staging.mecone.ac.ke
NODE_ENV=production
POSTGRES_PASSWORD=<generated-db-password>
DATABASE_URL=postgresql://mec_one:<generated-db-password>@db:5432/mec_one
FILE_ENCRYPTION_KEY=<64-hex-char-key>
ALTCHA_HMAC_KEY=<another-64-hex-char-key>
UPLOADS_DIR=/var/mec-one/uploads
APP_ENV=staging
EMAIL_PROVIDER=outbox
EMAIL_FROM_ADDRESS=admissions-test@example.invalid
EMAIL_FROM_NAME="MEC ONE Staging Test Outbox"
BACKUP_REMOTE=b2:mec-one-backups/staging
BACKUP_PASSPHRASE=<generated-backup-passphrase>
```

## 3. Point DNS & Launch Staging with Automatic HTTPS

1. Create an `A` record for `STAGING_DOMAIN` pointing to the Contabo VPS IP.
2. Clone the repository into `/opt/mec-one`.
3. Build and start:

```bash
cd /opt/mec-one
docker compose -f deploy/docker-compose.staging.yml --env-file /etc/mec-one/.env up -d --build
```

4. Run the migrations, apply append-only triggers, seed baseline school configuration (test accounts are automatically skipped outside local dev), and create the first Super Admin:

```bash
docker compose -f deploy/docker-compose.staging.yml --env-file /etc/mec-one/.env \
  run --rm tools npm run db:setup

# Create the first Super Admin with a strong generated password (or enter your own interactively)
docker compose -f deploy/docker-compose.staging.yml --env-file /etc/mec-one/.env \
  run --rm -it tools npx tsx src/db/create-admin.ts
```

5. Verify HTTPS health endpoint:

```bash
curl -fsS https://<STAGING_DOMAIN>/api/health
```

## 4. Configure Nightly Off-Server Backups (30-Day Retention) & Restore Test

1. Configure an off-server `rclone` remote (e.g. Backblaze B2, Cloudflare R2, AWS S3, or another server via SFTP):

```bash
sudo rclone config
```

2. Make the backup script executable and run a test backup:

```bash
sudo chmod +x /opt/mec-one/deploy/backup-offsite.sh
sudo /opt/mec-one/deploy/backup-offsite.sh
```

3. Prove the backup restores cleanly into a temporary test database:

```bash
LATEST_DUMP="$(ls -t /var/backups/mec-one/mec-one-db-*.dump.enc | head -n1)"
BACKUP_PASSPHRASE="$(grep -E '^BACKUP_PASSPHRASE=' /etc/mec-one/.env | cut -d'=' -f2- | tr -d '"')"

docker compose -f deploy/docker-compose.staging.yml exec -T db psql -U mec_one -d postgres -c "DROP DATABASE IF EXISTS mec_one_restore_test;" -c "CREATE DATABASE mec_one_restore_test;"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "pass:${BACKUP_PASSPHRASE}" -in "${LATEST_DUMP}" \
  | docker compose -f deploy/docker-compose.staging.yml exec -T db pg_restore -U mec_one -d mec_one_restore_test --no-owner
docker compose -f deploy/docker-compose.staging.yml exec -T db psql -U mec_one -d mec_one_restore_test -c "SELECT count(*) AS users FROM users; SELECT count(*) AS sections FROM sections;"
docker compose -f deploy/docker-compose.staging.yml exec -T db psql -U mec_one -d postgres -c "DROP DATABASE mec_one_restore_test;"
```

4. Schedule nightly at 2:00 AM Nairobi time (23:00 UTC):

```bash
sudo crontab -e
# Add:
0 23 * * * /opt/mec-one/deploy/backup-offsite.sh >> /var/log/mec-one-backup.log 2>&1
```

## 5. Shared Demo Sign-ins (Staging Only)

Six sign-ins, one per role including Super Admin, listed on the login page. One click signs in, with no password or two-factor. They work only while `APP_ENV=staging` and `DEMO_SIGN_INS=on`, with no end date. Staff accounts are not affected.

Anyone who has the staging link can use them, as Super Admin too. Keep staging on made-up data.

1. In `/etc/mec-one/.env`, set `DEMO_SIGN_INS=on` and recreate the app container.
2. Create the accounts. It asks for nothing. Run it again to put them back as they were.

```bash
docker compose -f deploy/docker-compose.staging-nginx.yml --env-file /etc/mec-one/.env \
  --profile tools run --rm tools npx tsx src/db/demo-accounts.ts
```

3. To switch them off, empty `DEMO_SIGN_INS` and recreate the app container. This also ends their open sessions. Then check Settings > Users and roles for accounts that testers added, because those keep working.
4. To deactivate the accounts as well, run the same command with `--remove` at the end.
