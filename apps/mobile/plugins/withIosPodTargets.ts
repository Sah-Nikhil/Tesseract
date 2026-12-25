import { withPodfile, type ConfigPlugin } from 'expo/config-plugins';

// Some libraries (async-storage, react-native-svg) still ask for iOS 12 or 13 in their resource
// bundles. Xcode 27 builds nothing below iOS 15 and stops, so every pod is raised to the app's
// own minimum. `ios/` is generated, so this lives here and not in the Podfile.
//
// op-sqlite reads `"op-sqlite": { "fts5": true }` from the first package.json above itself. In a
// bun workspace that is the repo's, not the app's, so iOS built SQLite without FTS5 and the first
// query failed ("no such module: fts5"). Its Gradle file falls back to the app's; its podspec doesn't.
const ANCHOR = 'post_install do |installer|\n';
const MARK = '# withIosPodTargets';

export function raisePodTargets(podfile: string): string {
  if (podfile.includes(MARK)) return podfile;
  if (!podfile.includes(ANCHOR)) throw new Error('withIosPodTargets: the Podfile has no post_install block');
  return podfile.replace(
    ANCHOR,
    `${ANCHOR}    ${MARK}
    app_minimum = podfile_properties['ios.deploymentTarget'] || '16.4'
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |config|
        asked = config.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
        next if asked.nil? || Gem::Version.new(asked) >= Gem::Version.new(app_minimum)
        config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = app_minimum
      end
    end
    if JSON.parse(File.read(File.join(__dir__, '..', 'package.json'))).dig('op-sqlite', 'fts5')
      sqlite = installer.pods_project.targets.find { |target| target.name == 'op-sqlite' }
      raise 'withIosPodTargets: no op-sqlite pod to turn FTS5 on for' if sqlite.nil?
      sqlite.build_configurations.each do |config|
        config.build_settings['GCC_PREPROCESSOR_DEFINITIONS'] = '$(inherited) SQLITE_ENABLE_FTS5=1'
      end
    end
`,
  );
}

const withIosPodTargets: ConfigPlugin = (config) =>
  withPodfile(config, (mod) => {
    mod.modResults.contents = raisePodTargets(mod.modResults.contents);
    return mod;
  });

export default withIosPodTargets;
