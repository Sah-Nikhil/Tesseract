/// <reference types="vite/client" />

// The nine `*.test.ts` files under src import from "bun:test", which exists only
// as an ambient module declaration inside @types/bun. Named here rather than left
// to automatic type inclusion, because automatic inclusion does not survive the
// shape of a Linux bun install and every CI run since 2026-08-25 died on it:
// ~890 errors under `recommendedTypeChecked`, every `describe`, `test` and
// `expect` in those files an unresolved type.
//
// Reproduced in WSL2 Ubuntu 24.04 (the runner's image family), A/B on one line:
//
//   with this reference        eslint exits 0
//   without it                 890 problems, 889 errors — the CI failure exactly
//   without it, tsc cold       typecheck exits 0
//
// That third line is what makes this expensive to chase: `tsc -p tsconfig.json`
// and eslint's project service disagree about the same files in the same tree, so
// the typecheck step stays green and only lint goes red. Do not read a passing
// typecheck as evidence that bun's types resolve.
//
// The difference is the install layout, not the dependency. On Linux bun symlinks
// `apps/desktop/node_modules/@types/bun` into `node_modules/.bun/@types+bun@…/`;
// on Windows it copies, which is why this was green on every local run and red on
// every CI run.
//
// Additive on purpose. `"types": ["bun"]` in tsconfig.json — the answer
// packages/shared uses, and the first thing to reach for — switches automatic
// inclusion OFF, taking @types/react and @types/react-dom with it. That works
// there because packages/shared needs nothing else; here it would trade one
// unresolved import for hundreds.
/// <reference types="bun" />
