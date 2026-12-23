export default {
  rootDir: '../../',
  testEnvironment: 'jsdom',
  extensionsToTreatAsEsm: ['.jsx'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^(.*)\\?url$': '<rootDir>/tests/config/fileUrlMock.js',
    // Reads `import.meta.env.DEV`, which CommonJS cannot parse.
    '^(.*)/utils/isDevBuild(\\.js)?$': '<rootDir>/tests/config/isDevBuildMock.js',
    // Reads `import.meta.url` to start a worker: the check runs on the page instead.
    '^(.*)/workers/createComposerGuardrailWorker(\\.js)?$':
      '<rootDir>/tests/config/composerGuardrailWorkerMock.js',
    '^(.*)/workers/createPiiModelWorker(\\.js)?$': '<rootDir>/tests/config/piiModelWorkerMock.js',
    // mammoth's Node build only accepts { buffer } / { path }; the document upload
    // code passes { arrayBuffer }, which only the browser build understands (Vite
    // resolves it through mammoth's `browser` field). Map it so jest exercises the
    // same build the shipped client bundle uses.
    '^mammoth$': '<rootDir>/client/node_modules/mammoth/mammoth.browser.js',
    '\\.(css|less|scss|sass)$': 'identity-obj-proxy',
    // Force a single React copy. Files under client/ resolve
    // client/node_modules/react while the test renderer (@testing-library/react
    // + react-dom from the root) would use the root copy — two React instances
    // make every real client hook fail with "Invalid hook call". Pin to the
    // CLIENT copy so tests exercise the same React major the shipped bundle
    // is built with.
    '^react$': '<rootDir>/client/node_modules/react',
    '^react/(.*)$': '<rootDir>/client/node_modules/react/$1',
    '^react-dom$': '<rootDir>/client/node_modules/react-dom',
    '^react-dom/(.*)$': '<rootDir>/client/node_modules/react-dom/$1'
  },
  modulePaths: [
    '<rootDir>/node_modules',
    '<rootDir>/client/node_modules',
    '<rootDir>/server/node_modules'
  ],
  transform: {
    '^.+\\.(js|jsx)$': [
      'babel-jest',
      {
        presets: [
          ['@babel/preset-env', { targets: { node: 'current' } }],
          ['@babel/preset-react', { runtime: 'automatic' }]
        ]
      }
    ]
  },
  // Jest ignores node_modules when transforming by default, but some
  // dependencies now ship ESM only and have no CJS build — `uuid` 14 is
  // `"type": "module"` with no `require` export, and `marked` 16+ /
  // `eventsource-parser` 4+ / `envalid` 9+ dropped their CJS builds too — so a CJS test that
  // reaches one through the code under test (useAppChat imports uuid,
  // marked.config imports marked, BaseAdapter imports eventsource-parser, config.js imports envalid) dies
  // on `SyntaxError: Unexpected token 'export'` before a single assertion runs.
  // `@xyflow/react` 13 and `@xyflow/system` 1 dropped their CJS builds as well,
  // and pull in the ESM-only d3 v3 packages (d3-drag, d3-zoom, …).
  // Let babel transform those, and only those. The pattern has to match nested
  // installs too (`client/node_modules/marked`), which it does: it tests the
  // whole resolved path.
  transformIgnorePatterns: [
    '/node_modules/(?!(?:uuid|marked|eventsource-parser|envalid|@xyflow/[^/]+|d3-[^/]+)/)'
  ],
  testMatch: [
    '**/tests/integration/**/*.test.js',
    '**/tests/unit/server/**/*.test.js',
    '**/tests/unit/client/**/*.test.jsx'
  ],
  // Fork the workers with a non-UTC clock: units specified in the viewer's
  // local calendar (chat recency buckets) are indistinguishable from UTC ones
  // when the container's zone *is* UTC, so the boundary tests cannot fail.
  globalSetup: '<rootDir>/tests/config/jest.globalSetup.js',
  setupFilesAfterEnv: ['<rootDir>/tests/config/jest.setup.js'],
  collectCoverageFrom: [
    'server/**/*.js',
    'client/src/**/*.{js,jsx}',
    '!server/tests/**',
    '!server/node_modules/**',
    '!client/node_modules/**',
    '!**/node_modules/**'
  ],
  coverageDirectory: 'tests/coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  testTimeout: 30000,
  maxWorkers: 4
};
