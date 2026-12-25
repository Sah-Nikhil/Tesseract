import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

import { adoptScenes } from "../../apps/mobile/plugins/withIosSceneLifecycle";

// The real file `expo prebuild` starts from, so an Expo update that changes it is caught here and
// not on the phone.
const template = join(import.meta.dir, "../../apps/mobile/node_modules/expo/template.tgz");
const entry = "package/ios/HelloWorld/AppDelegate.swift";
const appDelegate = execFileSync("tar", ["-xzOf", template, entry], { encoding: "utf8" });

test("ios_port React Native starts from the scene, and only from there", () => {
  const out = adoptScenes(appDelegate);
  expect(out).not.toContain("UIScreen.main.bounds");
  expect(out.split("startReactNative(").length - 1).toBe(1);
  expect(out.indexOf("startReactNative(")).toBeGreaterThan(out.indexOf("class SceneDelegate"));
  expect(out).toContain("reactNativeFactory = factory");
});

test("ios_port a second prebuild doesn't add the scene twice", () => {
  expect(adoptScenes(adoptScenes(appDelegate))).toBe(adoptScenes(appDelegate));
});

test("ios_port an AppDelegate without the old start stops the prebuild", () => {
  expect(() => adoptScenes("class AppDelegate {}\n")).toThrow("AppDelegate");
});
