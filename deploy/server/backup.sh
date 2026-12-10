#!/usr/bin/env bash
# Dumps the database to a compressed file:  ./backup.sh  [output-folder]     (run from this folder, on the server)
# Keep copies OFF this machine. A backup holds users' encrypted AI keys, audit history and pairings: treat the file as a secret.
set -euo pipefail
out="${1:-./backups}"; mkdir -p "$out"; chmod 700 "$out"
f="$out/palmdeck-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"
docker compose exec -T db pg_dump -U orvia --no-owner orvia | gzip > "$f"
chmod 600 "$f"
test -s "$f" || { echo "backup is empty, something is wrong" >&2; exit 1; }
echo "wrote $f ($(du -h "$f" | cut -f1))"
