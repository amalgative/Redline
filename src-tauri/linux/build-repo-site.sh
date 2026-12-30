#!/usr/bin/env bash
# Build an optionally GPG-signed APT (Debian/Ubuntu/Mint) and DNF/RPM (Fedora/RHEL/openSUSE)
# package repository site from built Amalgative Redline .deb (amd64/arm64) and .rpm
# (x86_64/aarch64) artifacts.
#
# Usage:
#   bash src-tauri/linux/build-repo-site.sh <assets-dir> <out-site-dir> <version> [base-url] [owner/repo]
set -euo pipefail

ASSETS_DIR="${1:-}"
OUT_DIR="${2:-}"
VERSION="${3:-}"
BASE_URL="${4:-https://redline.amalgative.com/repos}"
REPO_SLUG="${5:-amalgative/Redline}"

if [ -z "$ASSETS_DIR" ] || [ -z "$OUT_DIR" ] || [ -z "$VERSION" ]; then
  echo "Usage: $0 <assets-dir> <out-site-dir> <version> [base-url] [owner/repo]" >&2
  exit 2
fi
[ -d "$ASSETS_DIR" ] || { echo "Assets directory not found: $ASSETS_DIR" >&2; exit 2; }

BASE_URL="${BASE_URL%/}"
rm -rf "$OUT_DIR"
mkdir -p "${OUT_DIR}/apt" "${OUT_DIR}/rpm"

KEY_FPR=""
if command -v gpg >/dev/null 2>&1; then
  KEY_FPR="$(gpg --list-secret-keys --with-colons 2>/dev/null | awk -F: '/^fpr:/{print $10; exit}' || true)"
fi
SIGNED=0
if [ -n "$KEY_FPR" ]; then
  SIGNED=1
  gpg --batch --yes --export "$KEY_FPR" > "${OUT_DIR}/amalgative-redline-archive-keyring.gpg"
  gpg --batch --yes --armor --export "$KEY_FPR" > "${OUT_DIR}/amalgative-redline.asc"
  echo "Signing APT & RPM repositories with GPG key ${KEY_FPR}"
fi

# --- Collect .deb and .rpm artifacts (flat dir or Tauri bundle tree) ---
DEB_COUNT=0
while IFS= read -r -d '' f; do
  cp "$f" "${OUT_DIR}/apt/"
  DEB_COUNT=$((DEB_COUNT + 1))
done < <(find "$ASSETS_DIR" -maxdepth 2 -type f -name '*.deb' -print0 | sort -z)

RPM_COUNT=0
while IFS= read -r -d '' f; do
  cp "$f" "${OUT_DIR}/rpm/"
  RPM_COUNT=$((RPM_COUNT + 1))
done < <(find "$ASSETS_DIR" -maxdepth 2 -type f -name '*.rpm' -print0 | sort -z)

if [ "$DEB_COUNT" -eq 0 ] && [ "$RPM_COUNT" -eq 0 ]; then
  echo "No .deb or .rpm packages found under ${ASSETS_DIR}" >&2
  exit 1
fi

# --- APT repository ---
if [ "$DEB_COUNT" -gt 0 ]; then
  (
    cd "${OUT_DIR}/apt"
    if command -v dpkg-scanpackages >/dev/null 2>&1; then
      dpkg-scanpackages --multiversion . /dev/null > Packages
    else
      # Portable fallback for RPM hosts (e.g. Fedora) without dpkg-dev:
      # extract the control file from each .deb ar archive and append RFC-822 stanzas.
      : > Packages
      TMP_CTRL="$(mktemp -d)"
      trap 'rm -rf "$TMP_CTRL"' EXIT
      for deb in *.deb; do
        [ -f "$deb" ] || continue
        rm -rf "${TMP_CTRL:?}/"*
        (cd "$TMP_CTRL" && ar x "${OLDPWD}/${deb}" 2>/dev/null)
        CTRL_TAR="$(find "$TMP_CTRL" -maxdepth 1 -type f -name 'control.tar*' | head -n 1)"
        [ -n "$CTRL_TAR" ] || { echo "Invalid .deb (no control.tar.*): $deb" >&2; exit 1; }
        CTRL_TXT="$(tar -xf "$CTRL_TAR" -O ./control 2>/dev/null || tar -xf "$CTRL_TAR" -O control)"
        SZ="$(stat -c%s "$deb")"
        SHA="$(sha256sum "$deb" | awk '{print $1}')"
        printf '%s\n' "$CTRL_TXT" | sed '/^[[:space:]]*$/d' >> Packages
        printf 'Filename: ./%s\nSize: %s\nSHA256: %s\n\n' "$deb" "$SZ" "$SHA" >> Packages
      done
    fi
    gzip -n -k -f Packages
    DATE_RFC="$(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S UTC')"
    PKGS_SZ="$(stat -c%s Packages)"
    PKGS_GZ_SZ="$(stat -c%s Packages.gz)"
    PKGS_SHA="$(sha256sum Packages | awk '{print $1}')"
    PKGS_GZ_SHA="$(sha256sum Packages.gz | awk '{print $1}')"
    cat > Release <<EOF
Origin: Amalgative Redline
Label: Amalgative Redline
Suite: stable
Codename: stable
Architectures: amd64 arm64
Components: main
Date: ${DATE_RFC}
Description: Amalgative Redline APT package repository (v${VERSION})
SHA256:
 ${PKGS_SHA} ${PKGS_SZ} Packages
 ${PKGS_GZ_SHA} ${PKGS_GZ_SZ} Packages.gz
EOF
    if [ "$SIGNED" -eq 1 ]; then
      gpg --batch --yes --digest-algo SHA256 -u "$KEY_FPR" -abs -o Release.gpg Release
      gpg --batch --yes --digest-algo SHA256 -u "$KEY_FPR" --clearsign -o InRelease Release
    fi
  )
fi

# --- RPM repository ---
if [ "$RPM_COUNT" -gt 0 ]; then
  (
    cd "${OUT_DIR}/rpm"
    if [ "$SIGNED" -eq 1 ] && command -v rpmsign >/dev/null 2>&1; then
      GPG_BIN="$(command -v gpg)"
      rpmsign \
        --define "_gpg_name ${KEY_FPR}" \
        --define "_openpgp_sign_id ${KEY_FPR}" \
        --define "__gpg ${GPG_BIN}" \
        --define "_gpg_sign_cmd_extra_args --batch" \
        --addsign *.rpm
    fi
    if command -v createrepo_c >/dev/null 2>&1; then
      createrepo_c --quiet .
      if [ "$SIGNED" -eq 1 ]; then
        gpg --batch --yes --digest-algo SHA256 -u "$KEY_FPR" --detach-sign --armor -o repodata/repomd.xml.asc repodata/repomd.xml
      fi
    else
      echo "Note: createrepo_c not installed; copied ${RPM_COUNT} .rpm file(s) without repodata." >&2
    fi
  )
fi

# --- Landing page ---
if [ "$SIGNED" -eq 1 ]; then
  APT_SNIPPET="sudo mkdir -p /etc/apt/keyrings
curl -fsSL ${BASE_URL}/amalgative-redline-archive-keyring.gpg | sudo tee /etc/apt/keyrings/amalgative-redline.gpg >/dev/null
echo \"deb [signed-by=/etc/apt/keyrings/amalgative-redline.gpg] ${BASE_URL}/apt ./\" | sudo tee /etc/apt/sources.list.d/amalgative-redline.list
sudo apt update && sudo apt install amalgative-redline"
  RPM_SNIPPET="sudo tee /etc/yum.repos.d/amalgative-redline.repo &lt;&lt;'REPO'
[amalgative-redline]
name=Amalgative Redline
baseurl=${BASE_URL}/rpm
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=${BASE_URL}/amalgative-redline.asc
REPO
sudo dnf install amalgative-redline"
  SIGN_NOTE=" · GPG-signed (<code>${KEY_FPR}</code>)"
else
  APT_SNIPPET="echo \"deb [trusted=yes] ${BASE_URL}/apt ./\" | sudo tee /etc/apt/sources.list.d/amalgative-redline.list
sudo apt update && sudo apt install amalgative-redline"
  RPM_SNIPPET="sudo tee /etc/yum.repos.d/amalgative-redline.repo &lt;&lt;'REPO'
[amalgative-redline]
name=Amalgative Redline
baseurl=${BASE_URL}/rpm
enabled=1
gpgcheck=0
REPO
sudo dnf install amalgative-redline"
  SIGN_NOTE=""
fi

cat > "${OUT_DIR}/index.html" <<EOF
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Amalgative Redline Linux Package Repository</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.5; color: #1d1d1f; }
    pre { background: #f2f2f5; padding: 12px 14px; border-radius: 8px; overflow-x: auto; font-size: 13px; }
    h1 { margin-bottom: 4px; }
    .meta { color: #555; margin-top: 0; }
  </style>
</head>
<body>
  <h1>Amalgative Redline Linux Packages</h1>
  <p class="meta">Latest version: <strong>v${VERSION}</strong>${SIGN_NOTE} · <a href="https://github.com/${REPO_SLUG}/releases/latest">GitHub Releases</a></p>

  <h2>Debian / Ubuntu / Linux Mint (APT — amd64 &amp; arm64)</h2>
  <pre>${APT_SNIPPET}</pre>

  <h2>Fedora / RHEL / openSUSE (DNF / RPM — x86_64 &amp; aarch64)</h2>
  <pre>${RPM_SNIPPET}</pre>
</body>
</html>
EOF

echo "Built Linux package repo site in ${OUT_DIR} (v${VERSION}, deb=${DEB_COUNT}, rpm=${RPM_COUNT}, signed=${SIGNED})"
