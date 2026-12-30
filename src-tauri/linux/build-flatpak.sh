#!/usr/bin/env bash
# Build a FUSE-free single-file Flatpak bundle from a built Amalgative Redline AppImage.
# Preserves the relocated Tesseract OCR sidecar and bundled LGPL library licences inside squashfs-root.
#
# Usage:
#   bash src-tauri/linux/build-flatpak.sh <path-to-AppImage> <version> <x86_64|aarch64> [out-dir]
set -euo pipefail

APPIMAGE="${1:-}"
VERSION="${2:-}"
ARCH="${3:-x86_64}"
OUT_DIR_ARG="${4:-}"

if [ -z "$APPIMAGE" ] || [ -z "$VERSION" ]; then
  echo "Usage: $0 <path-to-AppImage> <version> [x86_64|aarch64] [out-dir]" >&2
  exit 2
fi
[ -f "$APPIMAGE" ] || { echo "AppImage not found: $APPIMAGE" >&2; exit 2; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TAURI_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APPIMAGE_ABS="$(readlink -f "$APPIMAGE")"
OUT_DIR="${OUT_DIR_ARG:-${TAURI_DIR}/target/release/bundle/flatpak}"
mkdir -p "$OUT_DIR"
OUT_FLATPAK="$(readlink -f "$OUT_DIR")/Amalgative-Redline_${VERSION}_${ARCH}.flatpak"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

chmod +x "$APPIMAGE_ABS"
(
  cd "$WORK"
  "$APPIMAGE_ABS" --appimage-extract >/dev/null
)

cp "${SCRIPT_DIR}/com.amalgative.redline.yml" "${WORK}/com.amalgative.redline.yml"
cp "${SCRIPT_DIR}/com.amalgative.redline.metainfo.xml" "${WORK}/com.amalgative.redline.metainfo.xml"
sed -i 's|<launchable type="desktop-id">.*</launchable>|<launchable type="desktop-id">com.amalgative.redline.desktop</launchable>|' \
  "${WORK}/com.amalgative.redline.metainfo.xml"

cat > "${WORK}/com.amalgative.redline.desktop" <<'EOF'
[Desktop Entry]
Categories=Graphics;Engineering;Office;
Comment=Calibrated PDF markup, takeoff, 3D BIM review, and live collaboration
Exec=amalgative-redline %U
Icon=com.amalgative.redline
Name=Amalgative Redline
Terminal=false
Type=Application
MimeType=application/pdf;application/vnd.amalgative.toolchest+json;x-scheme-handler/amalgative-redline;
EOF

if [ -f "${TAURI_DIR}/icons/128x128@2x.png" ]; then
  cp "${TAURI_DIR}/icons/128x128@2x.png" "${WORK}/icon.png"
elif [ -f "${TAURI_DIR}/icons/128x128.png" ]; then
  cp "${TAURI_DIR}/icons/128x128.png" "${WORK}/icon.png"
else
  echo "No icon PNG found under ${TAURI_DIR}/icons" >&2
  exit 1
fi

flatpak-builder \
  --user \
  --force-clean \
  --disable-rofiles-fuse \
  --arch="$ARCH" \
  --repo="${WORK}/repo" \
  "${WORK}/build" \
  "${WORK}/com.amalgative.redline.yml"

flatpak build-bundle \
  --arch="$ARCH" \
  "${WORK}/repo" \
  "$OUT_FLATPAK" \
  com.amalgative.redline

echo "Built: ${OUT_FLATPAK} ($(du -h "$OUT_FLATPAK" | cut -f1))"
