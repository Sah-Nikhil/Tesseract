import { AndroidConfig, withAndroidManifest, withDangerousMod, XML, type ConfigPlugin } from 'expo/config-plugins';

// v0.32.1: keep the phone's data out of Android backups.
//
// The phone keeps its notes in a plaintext SQLite database, plus memos, attachments
// and share spool files, all in its private storage. Auto Backup would hand that to
// Google Drive, encrypted to the user's Google account rather than to the paired
// devices. `android.allowBackup: false` in app.config.ts turns cloud backup off
// (Expo's own `withAllowBackup` writes it). On Android 12+ some manufacturers still
// copy app data phone-to-phone when it is false, so this plugin adds the
// `android:dataExtractionRules` file, whose `<device-transfer>` section says no too.
//
// Same standing as `withPipelineService`: `android/` is committed and hand-patched,
// so what ships is the committed manifest and
// `android/app/src/main/res/xml/data_extraction_rules.xml`. This plugin exists so a
// future `expo prebuild --clean` writes the same file and attribute instead of
// silently dropping them. `scripts/lib/no-android-backup.test.ts` checks that the
// committed file holds the same XML as `DATA_EXTRACTION_RULES_XML` (line endings and
// surrounding whitespace aside). Change one, change the other.
//
// Everything lives in this one file because Expo loads a plugin by transpiling it on
// its own: a relative import of a sibling `.ts` fails with "Cannot find module".

/** The resource name, i.e. `@xml/data_extraction_rules`. */
export const DATA_EXTRACTION_RULES_NAME = 'data_extraction_rules';

// Schema: https://developer.android.com/identity/data/autobackup (the "Android 12 or
// higher" syntax). `path="."` means the whole domain, recursively. `root` already
// contains `file`, `database` and `sharedpref`; they are listed anyway so a reader
// does not have to know that. `external` is getExternalFilesDir() and `device_root`
// is device-protected storage, neither of which is under `root`. There is no
// `<cross-platform-transfer>` section: that transfer only runs for an app that names
// its iOS counterpart's bundle and team IDs, and this one names none.
const EXCLUDED_DOMAINS = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root'];

const excludes = EXCLUDED_DOMAINS.map((domain) => `    <exclude domain="${domain}" path="."/>`).join('\n');

/** The rules file's contents; the committed copy must match. */
export const DATA_EXTRACTION_RULES_XML = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
${excludes}
  </cloud-backup>
  <device-transfer>
${excludes}
  </device-transfer>
</data-extraction-rules>
`;

const withRulesFile: ConfigPlugin = (config) =>
  withDangerousMod(config, [
    'android',
    async (mod) => {
      // `XML.writeXMLAsync` creates `res/xml/` when it is missing, which it is on a
      // fresh prebuild. Joined by hand because node's `path` has no types in this
      // workspace (`"types": ["jest"]`); Windows accepts the forward slashes.
      const file = `${mod.modRequest.platformProjectRoot}/app/src/main/res/xml/${DATA_EXTRACTION_RULES_NAME}.xml`;
      await XML.writeXMLAsync({ path: file, xml: DATA_EXTRACTION_RULES_XML });
      return mod;
    },
  ]);

const withRulesAttribute: ConfigPlugin = (config) =>
  withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:dataExtractionRules'] = `@xml/${DATA_EXTRACTION_RULES_NAME}`;
    return mod;
  });

export const withNoBackup: ConfigPlugin = (config) => withRulesAttribute(withRulesFile(config));

export default withNoBackup;
