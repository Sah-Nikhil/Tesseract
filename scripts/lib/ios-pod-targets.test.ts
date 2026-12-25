import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { raisePodTargets } from "../../apps/mobile/plugins/withIosPodTargets";

const podfile = "target 'Tesseract' do\n  post_install do |installer|\n    react_native_post_install(installer)\n  end\nend\n";

test("ios_port the pods are raised to the app's minimum before React Native's own step", () => {
  const out = raisePodTargets(podfile);
  expect(out.indexOf("IPHONEOS_DEPLOYMENT_TARGET")).toBeGreaterThan(out.indexOf("post_install do"));
  expect(out.indexOf("IPHONEOS_DEPLOYMENT_TARGET")).toBeLessThan(out.indexOf("react_native_post_install("));
});

test("ios_port SQLite is built with the search module the app's package.json asks for", () => {
  const app = JSON.parse(readFileSync(join(import.meta.dir, "../../apps/mobile/package.json"), "utf8"));
  expect(app["op-sqlite"].fts5).toBe(true);
  expect(raisePodTargets(podfile)).toContain("SQLITE_ENABLE_FTS5=1");
});

test("ios_port a second prebuild doesn't add the step twice", () => {
  expect(raisePodTargets(raisePodTargets(podfile))).toBe(raisePodTargets(podfile));
});

test("ios_port a Podfile without the block stops the prebuild", () => {
  expect(() => raisePodTargets("target 'Tesseract' do\nend\n")).toThrow("post_install");
});
