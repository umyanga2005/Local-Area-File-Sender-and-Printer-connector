'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

exports.default = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') {
    return;
  }

  const productFilename = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${productFilename}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`[afterSign] Expected macOS app bundle not found at: ${appPath}`);
  }

  const fixScriptPath = path.resolve(__dirname, '..', 'macos', 'Fix Mac Damaged Error.command');
  if (fs.existsSync(fixScriptPath)) {
    try {
      fs.chmodSync(fixScriptPath, 0o755);
    } catch {
      // ignore chmod errors on non-POSIX filesystems
    }
  }

  const hasDeveloperCert = Boolean(process.env.CSC_LINK && process.env.CSC_LINK.trim());
  const appleId = (process.env.APPLE_ID || '').trim();
  const applePassword = (process.env.APPLE_APP_SPECIFIC_PASSWORD || '').trim();
  const appleTeamId = (process.env.APPLE_TEAM_ID || '').trim();

  if (!hasDeveloperCert) {
    console.log(`[afterSign] Applying clean deep ad-hoc signature for unsigned macOS build: ${appPath}`);
    try {
      run('xattr', ['-cr', appPath]);
    } catch {
      // ignore if xattr is unavailable or no attributes exist
    }
    run('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', appPath]);
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
    console.log('[afterSign] Ad-hoc signature verified cleanly.');
    return;
  }

  console.log(`[afterSign] Verifying Developer ID signature for: ${appPath}`);
  run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);

  if (appleId && applePassword && appleTeamId) {
    const tmpZip = path.join(
      os.tmpdir(),
      `localbridge-notarize-${Date.now()}-${process.pid}.zip`
    );
    try {
      console.log('[afterSign] Creating archive for Apple notarization...');
      run('ditto', ['-c', '-k', '--keepParent', appPath, tmpZip]);
      console.log('[afterSign] Submitting app bundle to Apple notarytool...');
      run('xcrun', [
        'notarytool',
        'submit',
        tmpZip,
        '--apple-id',
        appleId,
        '--password',
        applePassword,
        '--team-id',
        appleTeamId,
        '--wait',
      ]);
      console.log('[afterSign] Stapling Apple notarization ticket...');
      run('xcrun', ['stapler', 'staple', appPath]);
      console.log('[afterSign] Apple notarization and stapling completed cleanly.');
    } finally {
      try {
        if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
      } catch {
        // ignore temp zip cleanup error
      }
    }
  } else {
    console.log(
      '[afterSign] Developer ID signed (APPLE_ID / APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID not all set, skipping notarization).'
    );
  }
};
