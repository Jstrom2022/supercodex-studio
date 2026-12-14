#!/usr/bin/env bash
set -euo pipefail

# Install Ubuntu 24.04+ AppArmor userns profile so Chromium sandbox works cleanly
# without ever falling back to insecure --no-sandbox.
PROFILE_SRC="/opt/SuperCodex Studio/apparmor/supercodex-studio"
PROFILE_DST="/etc/apparmor.d/supercodex-studio"

if [ -f "${PROFILE_SRC}" ] && [ -d "/etc/apparmor.d" ]; then
  cp "${PROFILE_SRC}" "${PROFILE_DST}"
  chmod 0644 "${PROFILE_DST}"
  if command -v apparmor_parser >/dev/null 2>&1; then
    apparmor_parser -r "${PROFILE_DST}" || true
  fi
fi

# Ensure bundled native binaries are executable
for bin_dir in "/opt/SuperCodex Studio/resources/bin"/*; do
  if [ -d "${bin_dir}" ]; then
    chmod +x "${bin_dir}"/* || true
  fi
done
