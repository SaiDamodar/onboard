#!/bin/bash
# Builds web/glass.js (React 19 + the Liquid Glass kit, vendored verbatim in glass-src/vendor, + the
# bridge) and web/glass.css (Tailwind v4, the kit's classes only). Needs: npm ci in glass-src (once).
set -e
cd "$(dirname "$0")/../glass-src"
[ -d node_modules ] || npm ci --no-audit --no-fund
B=node_modules/.bin
# the kit is vendored byte for byte: refuse to build an edited copy
( cd vendor/liquid-glass && sha256sum -c --quiet ../../VENDOR.sha256 )
BANNER="/*! Onboard glass: React $(node -p 'require("react/package.json").version') (MIT, Meta), UI SDK $(node -p 'require("@ui-sdk/react/package.json").version') (Apache-2.0, Vercel), Liquid Glass UI $(cat UPSTREAM) (MIT, (c) 2026 Bilal Abdullah Gursen, https://github.com/bilalgursen/liquid-glass). Licenses: glass-src/LICENSE*. */"
$B/esbuild bridge.tsx --bundle --format=iife --minify --target=es2020 --legal-comments=none \
  --define:process.env.NODE_ENV='"production"' --jsx=automatic --banner:js="$BANNER" --outfile=../web/glass.js --log-level=warning
$B/tailwindcss -i glass.css -o ../web/glass.css --minify 2>&1 | grep -v "^≈" || true
ls -la ../web/glass.js ../web/glass.css
gzip -9c ../web/glass.js | wc -c | sed 's/^/glass.js gzip bytes: /'
