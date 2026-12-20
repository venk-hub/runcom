#!/usr/bin/env bash
# Builds Runcom for the release architectures (package.json "gridterm"."releaseArchs"; Apple Silicon only while Intel is
# paused), wraps each in a drag-to-install DMG, writes dist/SHA256SUMS.
# The version comes from package.json. Signing and notarization of the apps happen in scripts/build.js and
# the DMGs are signed/notarized here, both only when the Apple credentials are in the environment
# (APPLE_SIGNING_IDENTITY, and ASC_KEY_PATH + ASC_KEY_ID + ASC_ISSUER_ID); otherwise they are skipped with a message.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
PRODUCT=$(node -p "require('./package.json').productName")
ARCHS=$(node -p "((require('./package.json').gridterm||{}).releaseArchs||['arm64']).join(' ')")
node scripts/build.js --arch all

for ARCH in $ARCHS; do
  APP="dist/$PRODUCT-darwin-$ARCH/$PRODUCT.app"
  STAGE=$(mktemp -d)
  cp -R "$APP" "$STAGE/"
  ln -s /Applications "$STAGE/Applications"
  OUT="dist/$PRODUCT-$VERSION-$ARCH.dmg"
  rm -f "$OUT"
  hdiutil create -volname "$PRODUCT" -srcfolder "$STAGE" -ov -format ULMO "$OUT" >/dev/null
  rm -rf "$STAGE"
  if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
    codesign --sign "$APPLE_SIGNING_IDENTITY" --timestamp "$OUT"
    if [ -n "${ASC_KEY_PATH:-}" ] && [ -n "${ASC_KEY_ID:-}" ] && [ -n "${ASC_ISSUER_ID:-}" ]; then
      xcrun notarytool submit "$OUT" --key "$ASC_KEY_PATH" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID" --wait
      xcrun stapler staple "$OUT"
    else
      echo "NOTARIZATION SKIPPED for $OUT: ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID are not all set."
    fi
  else
    echo "SIGNING SKIPPED for $OUT: APPLE_SIGNING_IDENTITY is not set (the DMG is unsigned)."
  fi
  echo "built $OUT ($(du -h "$OUT" | cut -f1))"
done

(cd dist && shasum -a 256 $(for A in $ARCHS; do echo "$PRODUCT-$VERSION-$A.dmg"; done) > SHA256SUMS)
echo "wrote dist/SHA256SUMS"
