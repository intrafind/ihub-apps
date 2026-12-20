// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

// A cluster worker for setup-guardrails-cluster.test.js: it runs no setup of
// its own, loads the guardrails the way a worker's config cache does, and
// reports which guardrails are on.
const { default: configCache } = await import('../../../configCache.js');
await configCache._reloadEntry('config/guardrails.json');
const { guardrails } = configCache.getGuardrails();
process.send({ guardrails: guardrails.map(({ id, enabled }) => ({ id, enabled })) }, () =>
  process.exit(0)
);
