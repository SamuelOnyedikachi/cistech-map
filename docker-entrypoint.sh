#!/bin/sh
# Runs as root only long enough to make the data volume usable, then drops to the
# unprivileged "nodejs" user. Fixes fresh Coolify volumes that are root-owned or
# empty (which left the API keys file unwritable and the key list empty).
set -e
DATA_DIR=/app/data

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  # Seed bundled files (map style, places, boundaries...) that an empty volume is missing.
  # Existing files on the volume are never overwritten.
  for f in /app/data-seed/* /app/data-seed/.[!.]*; do
    [ -e "$f" ] || continue
    name=$(basename "$f")
    [ -e "$DATA_DIR/$name" ] || cp -a "$f" "$DATA_DIR/$name"
  done
  chown -R nodejs:nodejs "$DATA_DIR"
  if [ -n "$API_KEYS_PATH" ]; then
    keys_dir=$(dirname "$API_KEYS_PATH")
    mkdir -p "$keys_dir"
    chown nodejs:nodejs "$keys_dir"
    [ -e "$API_KEYS_PATH" ] && chown nodejs:nodejs "$API_KEYS_PATH"
  fi
  exec su-exec nodejs "$@"
fi

exec "$@"
