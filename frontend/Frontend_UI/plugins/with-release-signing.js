// 프로덕션 릴리스 서명 설정을 버전 관리되는 Expo config plugin으로 유지한다.
// ATRIA_UPLOAD_STORE_FILE 환경변수/Gradle 속성이 주어지면 release 키스토어를 사용하고,
// 내부 테스트 빌드에서는 기존 업그레이드 연속성을 위해 debug 키스토어로 폴백한다.
const RELEASE_SIGNING_CONFIG = `        release {
            def releaseStoreFile = findProperty('ATRIA_UPLOAD_STORE_FILE') ?: System.getenv('ATRIA_UPLOAD_STORE_FILE')
            if (releaseStoreFile) {
                storeFile file(releaseStoreFile)
                storePassword(findProperty('ATRIA_UPLOAD_STORE_PASSWORD') ?: System.getenv('ATRIA_UPLOAD_STORE_PASSWORD'))
                keyAlias(findProperty('ATRIA_UPLOAD_KEY_ALIAS') ?: System.getenv('ATRIA_UPLOAD_KEY_ALIAS'))
                keyPassword(findProperty('ATRIA_UPLOAD_KEY_PASSWORD') ?: System.getenv('ATRIA_UPLOAD_KEY_PASSWORD'))
            }
        }`;

const RELEASE_BUILD_TYPE_SIGNING = `            // Production Play Store release: provide ATRIA_UPLOAD_STORE_FILE / STORE_PASSWORD / KEY_ALIAS / KEY_PASSWORD.
            // Without those secrets, internal S22 pre-release builds fall back to debug.keystore for upgrade continuity.
            def hasReleaseKeystore = (findProperty('ATRIA_UPLOAD_STORE_FILE') ?: System.getenv('ATRIA_UPLOAD_STORE_FILE')) as boolean
            signingConfig hasReleaseKeystore ? signingConfigs.release : signingConfigs.debug`;

function applyReleaseSigning(contents) {
  if (typeof contents !== 'string' || !contents) {
    throw new Error('with-release-signing: build.gradle contents must be a non-empty string');
  }
  if (contents.includes('ATRIA_UPLOAD_STORE_FILE')) {
    return contents;
  }

  let next = contents;

  const signingConfigsPattern = /(signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\n\s*\})(\s*\n\s*\})/;
  if (!signingConfigsPattern.test(next)) {
    throw new Error('with-release-signing: could not find signingConfigs.debug block in app/build.gradle');
  }
  next = next.replace(signingConfigsPattern, `$1\n${RELEASE_SIGNING_CONFIG}$2`);

  const releaseSigningPattern = /(buildTypes\s*\{[\s\S]*?\brelease\s*\{[\s\S]*?)([ \t]*signingConfig\s+signingConfigs\.debug)/;
  if (!releaseSigningPattern.test(next)) {
    throw new Error('with-release-signing: could not find buildTypes.release signingConfig in app/build.gradle');
  }
  next = next.replace(releaseSigningPattern, `$1${RELEASE_BUILD_TYPE_SIGNING}`);

  return next;
}

const withReleaseSigning = config => {
  const { withAppBuildGradle } = require('expo/config-plugins');
  return withAppBuildGradle(config, next => {
    next.modResults.contents = applyReleaseSigning(next.modResults.contents);
    return next;
  });
};

withReleaseSigning.applyReleaseSigning = applyReleaseSigning;

module.exports = withReleaseSigning;
