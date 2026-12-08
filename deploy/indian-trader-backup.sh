#!/bin/sh
set -eu

TRADER_DATA_DIR="${TRADER_DATA_DIR:-/var/lib/indian-trader}"
BACKUP_DIR="${BACKUP_DIR:-$TRADER_DATA_DIR/backups}"
DB_PATH="$TRADER_DATA_DIR/state/trading.sqlite"

if [ ! -f "$DB_PATH" ]; then
    echo "SQLite database not found: $DB_PATH" >&2
    exit 1
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
tmp_path="$BACKUP_DIR/trading-$timestamp.sqlite.tmp"
backup_path="$BACKUP_DIR/trading-$timestamp.sqlite"
sqlite3 "$DB_PATH" ".backup '$tmp_path'"
chmod 600 "$tmp_path"
mv "$tmp_path" "$backup_path"
find "$BACKUP_DIR" -type f -name 'trading-*.sqlite' -mtime +14 -delete
