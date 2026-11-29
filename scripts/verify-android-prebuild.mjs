#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const frontendDir = path.join(root, 'frontend/Frontend_UI');
const androidDir = path.join(frontendDir, 'android');

const args = process.argv.slice(2);
const mergedIdx = args.indexOf('--merged-manifest');
const mergedManifestPath = mergedIdx >= 0 ? args[mergedIdx + 1] : null;

const appJson = JSON.parse(fs.readFileSync(path.join(frontendDir, 'app.json'), 'utf8'));
const pkgJson = JSON.parse(fs.readFileSync(path.join(frontendDir, 'package.json'), 'utf8'));

assert.equal(pkgJson.version, appJson.expo.version, 'package.json and app.json version must match');

const manifestPath = path.join(androidDir, 'app/src/main/AndroidManifest.xml');
const gradlePath = path.join(androidDir, 'app/build.gradle');
const netSecPath = path.join(androidDir, 'app/src/main/res/xml/network_security_config.xml');

const manifest = fs.readFileSync(manifestPath, 'utf8');
assert.match(manifest, /android:allowBackup="false"/, 'AndroidManifest must set android:allowBackup="false"');
assert.match(manifest, /android:usesCleartextTraffic="false"/, 'AndroidManifest must disable global cleartext traffic');
assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/, 'AndroidManifest must attach network_security_config');

// In prebuild source AndroidManifest.xml, Expo blockedPermissions emits tools:node="remove"
// so the Android manifest merger strips SYSTEM_ALERT_WINDOW from the final release manifest.
const sysAlertTags = manifest.match(/<uses-permission\b[^>]*SYSTEM_ALERT_WINDOW[^>]*>/g) || [];
for (const tag of sysAlertTags) {
  assert.match(
    tag,
    /tools:node="remove"/,
    `SYSTEM_ALERT_WINDOW in source AndroidManifest must only appear with tools:node="remove", got: ${tag}`,
  );
}

if (mergedManifestPath) {
  const merged = fs.readFileSync(path.resolve(mergedManifestPath), 'utf8');
  assert.match(merged, /android:allowBackup="false"/, 'Merged release manifest must set android:allowBackup="false"');
  assert.doesNotMatch(merged, /SYSTEM_ALERT_WINDOW/, 'Merged release manifest must not request SYSTEM_ALERT_WINDOW');
}

const netSec = fs.readFileSync(netSecPath, 'utf8');
assert.match(netSec, /<base-config\s+cleartextTrafficPermitted="false"\s*\/>/);

const gradle = fs.readFileSync(gradlePath, 'utf8');
assert.match(gradle, new RegExp(`versionCode\\s+${appJson.expo.android.versionCode}\\b`), 'Gradle versionCode must match app.json');
assert.match(gradle, new RegExp(`versionName\\s+"${appJson.expo.version.replace(/\./g, '\\.')}"`), 'Gradle versionName must match app.json');
assert.match(gradle, /ATRIA_UPLOAD_STORE_FILE/, 'Gradle build must include ATRIA_UPLOAD_STORE_FILE release signing config');
assert.match(gradle, /hasReleaseKeystore\s*\?\s*signingConfigs\.release\s*:\s*signingConfigs\.debug/);

console.log(
  `OK: Android prebuild hardening verified (version=${appJson.expo.version}, versionCode=${appJson.expo.android.versionCode}, sysAlertRemoveDirectives=${sysAlertTags.length}${mergedManifestPath ? ', mergedManifest=checked' : ''})`,
);
