// v0.11: minimal Jest setup, added for the pure-logic test seams (flatten/tiptap
// compat/timeline bucketing/uuid). `jest-expo` gives us mocks for the native expo
// modules some of these touch (e.g. `expo-crypto`) without needing a device/simulator.
module.exports = {
  preset: 'jest-expo',
  // The first test of a file also pays for loading React Native, which took over the default 5 s
  // on a busy computer.
  testTimeout: 20_000,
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
  // v0.31: `lib/share-classify.ts` is the first tested file that imports *runtime*
  // code from `@tesseract/shared` (every earlier test imported only its types). The
  // transform adds `@babel/runtime` helpers to `packages/shared/src/*.ts`, and jest
  // resolves those from the shared package's own folder upward, where bun installs no
  // `@babel/runtime`: "Cannot find module '@babel/runtime/helpers/interopRequireDefault'
  // from '../../packages/shared/src/tokens.ts'". Falling back to this app's
  // node_modules, which pins `@babel/runtime` for exactly this reason, fixes it.
  moduleDirectories: ['node_modules', '<rootDir>/node_modules'],
  // v0.37.1 round 11: the tsconfig path aliases, for tests that load the production API client
  // (`src/api/client-pairing.test.ts`), whose imports use them.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@modules/(.*)$': '<rootDir>/modules/$1',
  },
};
