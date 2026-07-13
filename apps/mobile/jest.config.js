// v0.11: minimal Jest setup, added for the pure-logic test seams (flatten/tiptap
// compat/timeline bucketing/uuid). `jest-expo` gives us mocks for the native expo
// modules some of these touch (e.g. `expo-crypto`) without needing a device/simulator.
module.exports = {
  preset: 'jest-expo',
  testMatch: ['**/src/**/*.test.ts'],
  // `@react-native/jest-preset`'s default transformIgnorePatterns assumes npm/
  // yarn's nested `node_modules/@scope/pkg/` layout. Bun hoists into a flattened
  // `node_modules/.bun/@scope+pkg@version+hash/node_modules/@scope/pkg/` layout,
  // which trips the preset's regex on the first (bun-internal) `node_modules/`
  // segment before it ever reaches the real `@react-native/...` one — every RN/
  // Expo ESM package in node_modules then fails to transform ("Cannot use import
  // statement outside a module"). Transforming everything sidesteps the mismatch;
  // this suite is small enough that the performance cost doesn't matter.
  transformIgnorePatterns: [],
};
