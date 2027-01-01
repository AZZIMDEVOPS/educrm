#!/usr/bin/env bash
# Nightly encrypted backup of MEC ONE PostgreSQL + encrypted uploads (copied off-server when BACKUP_REMOTE is set).
# Schedule via root cron at 02:00 Africa/Nairobi (23:00 UTC):
#   0 23 * * * /opt/mec-one/deploy/backup-offsite.sh >> /var/log/mec-one-backup.log 2>&1
#
# IMPORTANT:
# - Never copy /etc/mec-one/.env or FILE_ENCRYPTION_KEY into the backup archive.
# - Keep a separate secure copy of FILE_ENCRYPTION_KEY and BACKUP_PASSPHRASE off-server.

set -euo pipefail

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="/var/backups/mec-one"
UPLOADS_DIR="/var/mec-one/uploads"
ENV_FILE="/etc/mec-one/.env"
RETENTION_DAYS=30

if [[ -n "${COMPOSE_FILE:-}" ]]; then
  ACTIVE_COMPOSE="${COMPOSE_FILE}"
elif [[ -f "/opt/mec-one/deploy/docker-compose.staging-nginx.yml" ]]; then
  ACTIVE_COMPOSE="/opt/mec-one/deploy/docker-compose.staging-nginx.yml"
else
  ACTIVE_COMPOSE="/opt/mec-one/deploy/docker-compose.staging.yml"
fi

if [[ ! -f "${ENV_FILE}" ]]; then
  echo "[ERROR] Missing ${ENV_FILE}" >&2
  exit 1
fi

BACKUP_REMOTE="$(grep -E '^BACKUP_REMOTE=' "${ENV_FILE}" | cut -d'=' -f2- | tr -d '"' || true)"
BACKUP_PASSPHRASE="$(grep -E '^BACKUP_PASSPHRASE=' "${ENV_FILE}" | cut -d'=' -f2- | tr -d '"' || true)"

if [[ -z "${BACKUP_PASSPHRASE}" ]]; then
  echo "[ERROR] Set BACKUP_PASSPHRASE in ${ENV_FILE}" >&2
  exit 1
fi

export BACKUP_PASSPHRASE

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

DB_DUMP_ENC="${BACKUP_DIR}/mec-one-db-${TIMESTAMP}.dump.enc"
UPLOADS_TAR="${BACKUP_DIR}/mec-one-uploads-${TIMESTAMP}.tar.gz"

echo "[${TIMESTAMP}] Starting PostgreSQL backup..."
docker compose -f "${ACTIVE_COMPOSE}" --env-file "${ENV_FILE}" exec -T db \
  pg_dump -U mec_one -d mec_one -Fc \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "${DB_DUMP_ENC}"

chmod 600 "${DB_DUMP_ENC}"

echo "[${TIMESTAMP}] Archiving already-encrypted uploads directory..."
if [[ -d "${UPLOADS_DIR}" ]]; then
  tar -czf "${UPLOADS_TAR}" -C "${UPLOADS_DIR}" .
  chmod 600 "${UPLOADS_TAR}"
fi

if [[ -n "${BACKUP_REMOTE}" ]]; then
  echo "[${TIMESTAMP}] Copying backups off-server to ${BACKUP_REMOTE}..."
  rclone copy "${DB_DUMP_ENC}" "${BACKUP_REMOTE}/db/"
  if [[ -f "${UPLOADS_TAR}" ]]; then
    rclone copy "${UPLOADS_TAR}" "${BACKUP_REMOTE}/uploads/"
  fi
  echo "[${TIMESTAMP}] Pruning off-server backups older than ${RETENTION_DAYS} days..."
  rclone delete "${BACKUP_REMOTE}/db/" --min-age "${RETENTION_DAYS}d"
  rclone delete "${BACKUP_REMOTE}/uploads/" --min-age "${RETENTION_DAYS}d"
else
  echo "[${TIMESTAMP}] BACKUP_REMOTE is empty — kept encrypted backup locally in ${BACKUP_DIR}. Configure BACKUP_REMOTE before real data."
fi

echo "[${TIMESTAMP}] Pruning local backups older than ${RETENTION_DAYS} days..."
find "${BACKUP_DIR}" -type f -mtime +"${RETENTION_DAYS}" -delete

unset BACKUP_PASSPHRASE
echo "[${TIMESTAMP}] Backup completed successfully."
