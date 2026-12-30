#!/usr/bin/env bash
# Build a FUSE-free Arch Linux .pkg.tar.zst package from a built Amalgative Redline AppImage.
# Preserves the relocated Tesseract OCR sidecar and bundled LGPL library licences inside /opt/amalgative-redline.
#
# Usage:
#   bash src-tauri/linux/build-arch.sh <path-to-AppImage> <version> <x86_64|aarch64> [out-dir]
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
OUT_DIR="${OUT_DIR_ARG:-${TAURI_DIR}/target/release/bundle/arch}"
mkdir -p "$OUT_DIR"
OUT_PKG="$(readlink -f "$OUT_DIR")/amalgative-redline-${VERSION}-1-${ARCH}.pkg.tar.zst"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

chmod +x "$APPIMAGE_ABS"
(
  cd "$WORK"
  "$APPIMAGE_ABS" --appimage-extract >/dev/null
)

STAGE="${WORK}/pkg"
mkdir -p \
  "${STAGE}/opt/amalgative-redline" \
  "${STAGE}/usr/bin" \
  "${STAGE}/usr/share/applications" \
  "${STAGE}/usr/share/icons/hicolor/256x256/apps" \
  "${STAGE}/usr/share/metainfo"

cp -a "${WORK}/squashfs-root/." "${STAGE}/opt/amalgative-redline/"
chmod 755 "${STAGE}/opt/amalgative-redline/AppRun"
if [ -f "${STAGE}/opt/amalgative-redline/usr/bin/amalgative-redline" ]; then
  chmod 755 "${STAGE}/opt/amalgative-redline/usr/bin/amalgative-redline"
fi
ln -s /opt/amalgative-redline/AppRun "${STAGE}/usr/bin/amalgative-redline"

cat > "${STAGE}/usr/share/applications/amalgative-redline.desktop" <<'EOF'
[Desktop Entry]
Categories=Graphics;Engineering;Office;
Comment=Calibrated PDF markup, takeoff, 3D BIM review, and live collaboration
Exec=/usr/bin/amalgative-redline %U
Icon=amalgative-redline
Name=Amalgative Redline
Terminal=false
Type=Application
MimeType=application/pdf;application/vnd.amalgative.toolchest+json;x-scheme-handler/amalgative-redline;
EOF

if [ -f "${TAURI_DIR}/icons/128x128@2x.png" ]; then
  install -Dm644 "${TAURI_DIR}/icons/128x128@2x.png" "${STAGE}/usr/share/icons/hicolor/256x256/apps/amalgative-redline.png"
elif [ -f "${TAURI_DIR}/icons/128x128.png" ]; then
  install -Dm644 "${TAURI_DIR}/icons/128x128.png" "${STAGE}/usr/share/icons/hicolor/256x256/apps/amalgative-redline.png"
fi

if [ -f "${SCRIPT_DIR}/com.amalgative.redline.metainfo.xml" ]; then
  install -Dm644 "${SCRIPT_DIR}/com.amalgative.redline.metainfo.xml" "${STAGE}/usr/share/metainfo/com.amalgative.redline.metainfo.xml"
  sed -i 's|<launchable type="desktop-id">.*</launchable>|<launchable type="desktop-id">amalgative-redline.desktop</launchable>|' \
    "${STAGE}/usr/share/metainfo/com.amalgative.redline.metainfo.xml"
fi

SIZE_BYTES="$(du -sb "${STAGE}" | awk '{print $1}')"
BUILD_DATE="$(date +%s)"

cat > "${STAGE}/.PKGINFO" <<EOF
pkgname = amalgative-redline
pkgbase = amalgative-redline
pkgver = ${VERSION}-1
pkgdesc = Calibrated PDF markup, takeoff, 3D BIM review, and live collaboration
url = https://github.com/amalgative/Redline
builddate = ${BUILD_DATE}
packager = Amalgative <support@amalgative.com>
size = ${SIZE_BYTES}
arch = ${ARCH}
license = Apache-2.0
provides = amalgative-redline
conflicts = amalgative-redline-appimage
depend = glibc
depend = gtk3
depend = webkit2gtk-4.1
depend = hicolor-icon-theme
EOF

(
  cd "$STAGE"
  tar --numeric-owner --owner=0 --group=0 --zstd -cf "$OUT_PKG" .PKGINFO opt usr
)
echo "Built: ${OUT_PKG} ($(du -h "$OUT_PKG" | cut -f1))"
