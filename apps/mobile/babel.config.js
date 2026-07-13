// v0.11: Metro doesn't need this file (the `expo` CLI applies `babel-preset-expo`
// internally for bundling), but Jest's `babel-jest` transform does — without an
// explicit babel.config.js, jest-expo has nothing telling it how to transpile
// ESM node_modules (e.g. `@react-native/js-polyfills`), and every test suite fails
// with "Cannot use import statement outside a module".
module.exports = function (api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
  };
};
