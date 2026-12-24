#!/usr/bin/env bash
# Check the project, then deploy the main Worker to Cloudflare.
# Needs CLOUDFLARE_API_TOKEN in the environment (or a saved wrangler login).
set -euo pipefail
cd "$(dirname "$0")/.."

for f in public/app.js public/player.js public/sw.js worker.js; do
  node --check "$f"
done

# Root copies must stay identical to public/.
for f in index.html styles.css app.js player.js player.html _headers; do
  if ! cmp -s "public/$f" "$f"; then
    echo "Root copy differs from public/: $f"
    exit 1
  fi
done

if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund
fi
npx wrangler deploy --yes "$@"
