// Babel only strips types. `npm run typecheck` checks them.
const shared = {
  testEnvironment: 'node',
  transform: {
    '^.+\\.ts$': [
      'babel-jest',
      {
        presets: [
          ['@babel/preset-env', { targets: { node: 'current' } }],
          '@babel/preset-typescript',
        ],
      },
    ],
  },
  setupFiles: ['<rootDir>/tests/setup/env.ts'],
};

/** @type {import('jest').Config} */
module.exports = {
  projects: [
    { ...shared, displayName: 'unit', roots: ['<rootDir>/tests/unit'] },
    // Needs a MongoDB replica set: `docker compose up -d --wait` or TEST_MONGODB_URI.
    {
      ...shared,
      displayName: 'integration',
      roots: ['<rootDir>/tests/integration'],
      // Every response must match the API docs.
      setupFilesAfterEnv: ['<rootDir>/tests/setup/documented-responses.ts'],
    },
  ],
};
