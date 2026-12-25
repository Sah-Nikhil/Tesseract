import { withPodfile, type ConfigPlugin } from 'expo/config-plugins';

// Some libraries (async-storage, react-native-svg) still ask for iOS 12 or 13 in their resource
// bundles. Xcode 27 builds nothing below iOS 15 and stops, so every pod is raised to the app's
// own minimum. `ios/` is generated, so this lives here and not in the Podfile.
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
`,
  );
}

const withIosPodTargets: ConfigPlugin = (config) =>
  withPodfile(config, (mod) => {
    mod.modResults.contents = raisePodTargets(mod.modResults.contents);
    return mod;
  });

export default withIosPodTargets;
