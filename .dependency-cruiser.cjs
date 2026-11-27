// Module boundaries from docs/04 "Dependency direction", enforced in CI (`npm run lint:boundaries`).
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'core-is-pure',
      comment: 'Rule 1: core imports nothing outside core: no Node, Electron, SDKs or other layers.',
      severity: 'error',
      from: { path: '^src/core/', pathNot: '\\.test(-util)?\\.ts$' },
      to: { pathNot: '^src/core/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'core-tests-only-test-libs',
      comment: 'Core tests may add vitest and fast-check, nothing else.',
      severity: 'error',
      from: { path: ['^src/core/.*\\.test(-util)?\\.ts$'] },
      to: { pathNot: ['^src/core/', '^node_modules/(vitest|fast-check|@vitest)/'] },
    },
    {
      name: 'core-no-node-types',
      comment: 'Rule 1 (types too): core does not even reference Node or npm types, except fast-check/vitest in tests.',
      severity: 'error',
      from: { path: '^src/core/', pathNot: '\\.test(-util)?\\.ts$' },
      to: { pathNot: '^src/core/' },
    },
    {
      name: 'app-only-core',
      comment: 'Rule 2: app imports core only and talks to the world through ports.',
      severity: 'error',
      from: { path: '^src/app/', pathNot: '\\.test(-util)?\\.ts$' },
      to: { pathNot: '^src/(core|app)/' },
    },
    {
      name: 'adapters-only-core-types-and-policy',
      comment: 'Rule 3 (Rev 7: core/policy pure helpers allowed): an adapter imports core/types and core/policy, never infra, app, main, lifecycle or another adapter.',
      severity: 'error',
      from: { path: '^src/adapters/([^/]+)/', pathNot: ['^src/adapters/contract-tests/', '\\.test(-util)?\\.ts$', '\\.fixture\\.ts$'] }, // fixtures are test code
      to: { pathNot: ['^src/core/(types|policy)/', '^src/adapters/$1/', '^node_modules/', '^(node:)?[a-z_]+$', '^(node:)?[a-z_]+/promises$'] }, // Node built-ins, and their promise APIs (fs/promises)
    },
    {
      name: 'contract-tests-no-infra',
      comment: 'The contract suite uses core and the fake agent only, so every adapter is tested the same way.',
      severity: 'error',
      from: { path: '^src/adapters/contract-tests/' },
      to: { path: '^src/(infra|app|main|renderer|preload)/' },
    },
    {
      name: 'infra-not-app-or-adapters',
      comment: 'Rule 4: infra implements ports; it never imports app, adapters, main or the renderer.',
      severity: 'error',
      from: { path: '^src/infra/', pathNot: '\\.test(-util)?\\.ts$' },
      to: { path: '^src/(app|adapters|main|renderer|preload)/' },
    },
    {
      name: 'renderer-isolated',
      comment: 'Rule 6: the renderer never imports Node, infra, app, adapters or main; core only as types.',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: ['^src/(infra|app|adapters|main|preload)/', '^(node:)?(fs|path|child_process|os|crypto|net|electron)$'] },
    },
    {
      name: 'renderer-core-types-only',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: '^src/core/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'shared-not-upward',
      comment: 'shared/ipc and shared/copy see core types only.',
      severity: 'error',
      from: { path: '^src/shared/', pathNot: '\\.test(-util)?\\.ts$' },
      to: { path: '^src/(infra|app|adapters|main|renderer|preload)/' },
    },
    {
      name: 'no-runtime-circular',
      comment: 'Cycles made only of type imports are erased at compile time and allowed.',
      severity: 'error',
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    exclude: { path: '^src/.*\\.d\\.ts$' },
  },
};
