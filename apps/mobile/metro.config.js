// metro.config.js
const { getDefaultConfig } = require("expo/metro-config");
const { withNativewind } = require("nativewind/metro");

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Treat .svg as a static asset so it can be require()'d and rendered by
// expo-image (which has native SVG support). Note: this means svg is NOT
// compiled into a React component — we render the file directly.
config.resolver.assetExts.push("svg");

module.exports = withNativewind(config, {
  // inline variables break PlatformColor in CSS variables
  inlineVariables: false,
  // We add className support manually via src/tw wrappers
  globalClassNamePolyfill: false,
});
