import { withAppDelegate, withInfoPlist, type ConfigPlugin } from 'expo/config-plugins';

// Built with the iOS 27 SDK, an app that starts the old way (window made in the AppDelegate) is
// stopped by UIKit before its first frame: "UIScene life cycle is required". Expo does this itself
// from SDK 58 (`ExpoAppSceneDelegate`); this is the same start for SDK 56. Delete this plugin when
// the app moves to 58.
const OLD_START = /#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n[\s\S]*?#endif\n/;
const MARK = '// withIosSceneLifecycle';

const SCENE_DELEGATE = `
${MARK}
@objc(SceneDelegate)
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  private var app: AppDelegate? { UIApplication.shared.delegate as? AppDelegate }

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene, let app, let factory = app.reactNativeFactory else { return }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    // expo-splash-screen and expo-system-ui read the window from the app delegate.
    app.window = window

    // A link that opens the app arrives here, but \`Linking.getInitialURL()\` reads launch options.
    var launchOptions: [UIApplication.LaunchOptionsKey: Any] = [:]
    if let url = connectionOptions.urlContexts.first?.url {
      launchOptions[UIApplication.LaunchOptionsKey(rawValue: "UIApplicationLaunchOptionsURLKey")] = url
    }
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions.isEmpty ? nil : launchOptions)
    self.scene(scene, openURLContexts: connectionOptions.urlContexts)
  }

  // UIKit no longer calls the app delegate for any of these, and Expo's modules listen there.
  func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
    for context in contexts {
      _ = app?.application(
        UIApplication.shared,
        open: context.url,
        options: [.openInPlace: context.options.openInPlace])
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    _ = app?.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
  }

  func sceneDidBecomeActive(_ scene: UIScene) { app?.applicationDidBecomeActive(UIApplication.shared) }
  func sceneWillResignActive(_ scene: UIScene) { app?.applicationWillResignActive(UIApplication.shared) }
  func sceneWillEnterForeground(_ scene: UIScene) { app?.applicationWillEnterForeground(UIApplication.shared) }
  func sceneDidEnterBackground(_ scene: UIScene) { app?.applicationDidEnterBackground(UIApplication.shared) }
}
`;

export function adoptScenes(appDelegate: string): string {
  if (appDelegate.includes(MARK)) return appDelegate;
  if (!OLD_START.test(appDelegate)) {
    throw new Error('withIosSceneLifecycle: the AppDelegate no longer starts React Native the way SDK 56 did');
  }
  return appDelegate.replace(OLD_START, '    // The window is made in SceneDelegate, below.\n') + SCENE_DELEGATE;
}

export const SCENE_MANIFEST = {
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      {
        UISceneConfigurationName: 'Default Configuration',
        UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
      },
    ],
  },
};

const withIosSceneLifecycle: ConfigPlugin = (config) =>
  withInfoPlist(
    withAppDelegate(config, (mod) => {
      mod.modResults.contents = adoptScenes(mod.modResults.contents);
      return mod;
    }),
    (mod) => {
      mod.modResults.UIApplicationSceneManifest = SCENE_MANIFEST;
      return mod;
    },
  );

export default withIosSceneLifecycle;
