// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * electron-builder afterSign hook for macOS.
 *
 * When building without a Developer ID certificate (e.g. local builds with
 * CSC_IDENTITY_AUTO_DISCOVERY=false or unsigned CI builds), Electron binaries remain
 * `linker-signed` with `Identifier=Electron` and `Info.plist=not bound`. On modern macOS,
 * TCC (Full Disk Access / App Data Protection) fails to match those processes against
 * `dev.supercodex.studio`, causing EPERM even after the user grants disk access.
 *
 * This hook performs a clean inside-out ad-hoc signature bound to Info.plist & entitlements
 * whenever the bundle is not already signed with a real certificate.
 */

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function runCodesign(args) {
  execFileSync('codesign', args, { stdio: 'inherit' });
}

function inspectSignature(appPath) {
  // codesign writes signature details to stderr even on exit code 0
  const res = spawnSync('codesign', ['-dvvv', appPath], { encoding: 'utf8' });
  return `${res.stdout || ''}\n${res.stderr || ''}`;
}

function collectFiles(dir, predicate, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      collectFiles(full, predicate, out);
    } else if (entry.isFile() && predicate(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function signTarget(targetPath, entitlementsPath) {
  const args = ['--force', '--sign', '-'];
  if (entitlementsPath) {
    args.push('--entitlements', entitlementsPath);
  }
  args.push(targetPath);
  runCodesign(args);
}

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  if (!fs.existsSync(appPath)) return;

  const sigInfo = inspectSignature(appPath);
  const hasRealCert = /^\s*Authority=/m.test(sigInfo);
  const needsAdhocBind =
    !hasRealCert ||
    sigInfo.includes('Signature=adhoc') ||
    sigInfo.includes('Info.plist=not bound') ||
    sigInfo.includes('code object is not signed at all');

  if (!needsAdhocBind) {
    console.log(`[mac-after-sign] ${appName}.app already signed with a certificate; skipping ad-hoc bind.`);
    return;
  }

  const projectDir = context.packager.projectDir;
  const entitlementsPath = path.join(projectDir, 'build', 'entitlements.mac.plist');
  const entitlements = fs.existsSync(entitlementsPath) ? entitlementsPath : null;

  console.log(`[mac-after-sign] Applying inside-out ad-hoc signature bound to Info.plist for ${appPath}...`);

  const contentsDir = path.join(appPath, 'Contents');
  const resourcesDir = path.join(contentsDir, 'Resources');
  const frameworksDir = path.join(contentsDir, 'Frameworks');

  // 1. Embedded native binaries & unpacked native addons (.node / .dylib / executables)
  const embeddedBins = collectFiles(path.join(resourcesDir, 'bin'), (full, name) => {
    if (name.endsWith('.json') || name.endsWith('-LICENSE') || name.endsWith('.txt')) return false;
    try {
      const mode = fs.statSync(full).mode;
      return (mode & 0o111) !== 0;
    } catch {
      return false;
    }
  });
  for (const bin of embeddedBins) {
    signTarget(bin, null);
  }

  const unpackedAddons = collectFiles(
    path.join(resourcesDir, 'app.asar.unpacked'),
    (_full, name) => name.endsWith('.node') || name.endsWith('.dylib') || name.endsWith('.so'),
  );
  for (const addon of unpackedAddons) {
    signTarget(addon, null);
  }

  // 2. Electron Framework inner binaries & libraries, then all .framework bundles
  const electronFw = path.join(frameworksDir, 'Electron Framework.framework');
  if (fs.existsSync(electronFw)) {
    const innerLibs = collectFiles(
      path.join(electronFw, 'Versions', 'A', 'Libraries'),
      (_full, name) => name.endsWith('.dylib'),
    );
    for (const lib of innerLibs) {
      signTarget(lib, null);
    }
    const crashpad = path.join(electronFw, 'Versions', 'A', 'Helpers', 'chrome_crashpad_handler');
    if (fs.existsSync(crashpad)) {
      signTarget(crashpad, null);
    }
  }

  if (fs.existsSync(frameworksDir)) {
    for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
      const full = path.join(frameworksDir, entry.name);
      if (entry.isDirectory() && entry.name.endsWith('.framework')) {
        // Sign nested helper apps/executables inside framework (e.g. ShipIt in Squirrel)
        const nestedExecutables = collectFiles(path.join(full, 'Versions', 'A', 'Resources'), (p, n) => {
          if (n.includes('.')) return false;
          try {
            return (fs.statSync(p).mode & 0o111) !== 0;
          } catch {
            return false;
          }
        });
        for (const exe of nestedExecutables) {
          signTarget(exe, null);
        }
        signTarget(full, null);
      }
    }

    // 3. Helper .app bundles
    for (const entry of fs.readdirSync(frameworksDir, { withFileTypes: true })) {
      const full = path.join(frameworksDir, entry.name);
      if (entry.isDirectory() && entry.name.endsWith('.app')) {
        signTarget(full, entitlements);
      }
    }
  }

  // 4. Main .app bundle (binds Info.plist -> Identifier=dev.supercodex.studio + seals resources)
  signTarget(appPath, entitlements);

  // 5. Verify integrity
  runCodesign(['--verify', '--deep', '--strict', appPath]);
  console.log(`[mac-after-sign] Verified ad-hoc signature for ${appName}.app.`);
};
