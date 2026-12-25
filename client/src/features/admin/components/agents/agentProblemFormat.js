// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/** The words for a problem of an agent, from what the server decided about it. */

/** Problems that stopped the agent; the others say that it may not get on. */
const STOPPED = new Set(['not_moving', 'blocked', 'failing']);

/** @returns {'danger'|'warning'} The tone of the badge of a problem. */
export function problemTone(problem) {
  return STOPPED.has(problem.kind) ? 'danger' : 'warning';
}

/** What is behind a problem: "3 failed runs in a row. The model or its provider failed." */
export function causeText(t, problem) {
  const cause = t(`admin.agents.attention.causes.${problem.cause}`);
  return problem.kind === 'failing'
    ? `${t('admin.agents.attention.failedRuns', { count: problem.count })} ${cause}`
    : cause;
}

/** Who can solve it; `owner` is not known on the agent's own page, which names them already. */
export function solverText(t, problem) {
  return problem.solver === 'owner' && problem.owner
    ? t('admin.agents.attention.solvers.ownerNamed', { name: problem.owner.name })
    : t(`admin.agents.attention.solvers.${problem.solver}`);
}
