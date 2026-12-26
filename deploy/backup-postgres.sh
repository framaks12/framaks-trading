#!/usr/bin/env bash
set -euo pipefail

# Framaks Trading — PostgreSQL Automated Backup Script
# Usage: DATABASE_URL="..." BACKUP_DIR="/var/backups/framaks-trading" ./deploy/backup-postgres.sh

BACKUP_DIR="${BACKUP_DIR:-/var/backups/framaks-trading}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/framaks_trading_${TIMESTAMP}.sql.gz"

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "ERROR: DATABASE_URL must be set." >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

pg_dump "${DATABASE_URL}" --no-owner --no-acl | gzip -9 > "${OUT_FILE}"
chmod 600 "${OUT_FILE}"
echo "[$(date -u +%FT%TZ)] Backup saved: ${OUT_FILE}"

# Prune backups older than RETENTION_DAYS
find "${BACKUP_DIR}" -name "framaks_trading_*.sql.gz" -mtime +"${RETENTION_DAYS}" -delete
