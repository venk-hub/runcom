#!/bin/sh
# Rebuilds the vendored Monaco (MIT) in this folder: core editor + syntax colouring only, no language services.
# Not run by the app or the tests. Usage: sh features/files/vendor/build.sh <empty scratch folder>
set -e
OUT="$(cd "$(dirname "$0")" && pwd)"
cd "$1"
[ -f package.json ] || npm init -y >/dev/null
npm install --ignore-scripts --no-save monaco-editor@0.52.2 esbuild@0.25.0
cat > entry.js <<'JS'
import 'monaco-editor/esm/vs/editor/edcore.main.js';
import 'monaco-editor/esm/vs/basic-languages/monaco.contribution.js';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
window.monaco = monaco;
JS
npx esbuild entry.js --bundle --minify --format=iife --loader:.ttf=file --asset-names=[name] --legal-comments=none --outfile="$OUT/monaco.js"
npx esbuild node_modules/monaco-editor/esm/vs/editor/editor.worker.js --bundle --minify --format=iife --legal-comments=none --outfile="$OUT/editor.worker.js"
cp node_modules/monaco-editor/LICENSE "$OUT/LICENSE.monaco"
