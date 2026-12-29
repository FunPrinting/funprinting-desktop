'use strict';
/**
 * electron-builder configuration (https://www.electron.build/configuration).
 *
 * Must stay a .cjs file: a .js config was skipped on the Windows CI runner in the partner
 * app, and package.json must have no "build" key (it would win over this file).
 *
 * macOS signing (see README "Building and signing"):
 *  - CSC_LINK or CSC_NAME set: `identity` is left unset, so electron-builder signs with
 *    that Developer ID Application certificate, with the hardened runtime and
 *    build/entitlements.mac.plist. It notarizes when Apple credentials are set
 *    (APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER, or APPLE_ID +
 *    APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, or APPLE_KEYCHAIN_PROFILE).
 *  - Neither set: `identity: "-"` (ad-hoc). The bundle is signed as `appId` with its
 *    Info.plist bound, so the funprinting-desktop:// scheme and notifications are tied to
 *    the app instead of "Electron". Hardened runtime is off: ad-hoc, it would reject
 *    Electron's own frameworks (library validation). Ad-hoc builds can't be notarized.
 *
 * Exported as a function so electron-builder reads the environment at build time;
 * `createConfig(env)` is used by test/builder-config.test.js.
 */
const APP_ID = 'com.funprinting.desktop';
const PRODUCT_NAME = 'FunPrinting';
const SCHEME = 'funprinting-desktop';
const ENTITLEMENTS = 'build/entitlements.mac.plist';
const ICON = 'assets/icon.png'; // 1024x1024; electron-builder makes .icns / .ico from it

const has = (env, name) => typeof env[name] === 'string' && env[name].trim() !== '';

/** A Developer ID certificate was given (electron-builder's CSC_LINK / CSC_NAME). */
function hasSigningCertificate(env) {
  return has(env, 'CSC_LINK') || has(env, 'CSC_NAME');
}

/** Apple notarization credentials, in any of the forms electron-builder accepts. */
function hasNotarizeCredentials(env) {
  return (
    (has(env, 'APPLE_API_KEY') && has(env, 'APPLE_API_KEY_ID') && has(env, 'APPLE_API_ISSUER')) ||
    (has(env, 'APPLE_ID') && has(env, 'APPLE_APP_SPECIFIC_PASSWORD') && has(env, 'APPLE_TEAM_ID')) ||
    has(env, 'APPLE_KEYCHAIN_PROFILE')
  );
}

function macSigning(env) {
  if (hasSigningCertificate(env)) {
    return {
      // identity not set: electron-builder uses the CSC_LINK / CSC_NAME certificate
      hardenedRuntime: true,
      entitlements: ENTITLEMENTS,
      entitlementsInherit: ENTITLEMENTS,
      notarize: hasNotarizeCredentials(env),
    };
  }
  return {
    identity: '-',
    hardenedRuntime: false,
    entitlements: ENTITLEMENTS,
    entitlementsInherit: ENTITLEMENTS,
    notarize: false,
  };
}

function createConfig(env = process.env) {
  return {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    artifactName: 'FunPrinting-Setup-${arch}.${ext}',
    protocols: [{ name: 'FunPrinting', schemes: [SCHEME] }],
    publish: [{ provider: 'github', owner: 'FunPrinting', repo: 'funprinting-desktop' }],
    directories: { output: 'dist', buildResources: 'build' },
    files: [
      'main.js',
      'preload.js',
      'offline.html',
      'offline.js',
      'lib/**',
      'assets/**',
      'package.json',
    ],
    mac: {
      target: [
        { target: 'dmg', arch: ['arm64', 'x64'] },
        { target: 'zip', arch: ['arm64', 'x64'] },
      ],
      category: 'public.app-category.productivity',
      icon: ICON,
      ...macSigning(env),
    },
    win: { target: 'nsis', icon: ICON },
    nsis: { oneClick: true, perMachine: false },
    linux: { target: ['AppImage'], category: 'Utility', icon: ICON },
  };
}

module.exports = () => createConfig(process.env);
module.exports.createConfig = createConfig;
module.exports.hasSigningCertificate = hasSigningCertificate;
module.exports.hasNotarizeCredentials = hasNotarizeCredentials;
module.exports.APP_ID = APP_ID;
module.exports.PRODUCT_NAME = PRODUCT_NAME;
module.exports.ENTITLEMENTS = ENTITLEMENTS;
