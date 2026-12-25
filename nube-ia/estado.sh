#!/usr/bin/env bash
# Frame · la nube de servicios: si va bien y cuánto lleva gastado. Solo lee.
#
# El plan gratis de Cloudflare da a toda la cuenta 100 000 filas escritas y 5 millones
# leídas al día en D1 (se reinicia a medianoche UTC) y 500 MB por base.
set -euo pipefail
cd "$(dirname "$0")"
export WRANGLER_SEND_METRICS=false
echo "Salud:"; curl -s -m 20 https://frame-ia.vtasvent.workers.dev/salud; echo
echo "Base (últimas 24 h):"
node node_modules/wrangler/bin/wrangler.js d1 info frame-ia 2>/dev/null | grep -E "database_size|rows_read_24h|rows_written_24h" | sed 's/[│]/ /g; s/  */ /g'
