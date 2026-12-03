# Implementation notes: iFinder browser for projects

**Date:** 2026-12-02

Five role notes written for the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md). Each role
read the concept and the code on `main` on its own; the plan merges them. Where a note and the plan disagree, the
plan wins (its section 2.3 lists the resolved conflicts).

| Note | Role | Main content |
| --- | --- | --- |
| [backend.md](backend.md) | Senior backend engineer | Endpoint contracts, error model, limits, filter compilation, `getfacetentries` parser plan, telemetry, backend slices |
| [frontend.md](frontend.md) | Senior frontend engineer | Component tree, hook contracts, keyboard and focus model, error-code states, i18n keys, client slices |
| [qa.md](qa.md) | Senior QA and automation engineer | Test pyramid, recordings and anonymiser, stand-in, parity harness, accessibility, performance, charters, exit criteria |
| [product.md](product.md) | Senior product manager | Issue decision, success metrics, MVP cut line, rollout and go/no-go, release notes, docs, communication |
| [security.md](security.md) | Security specialist | Threat model, controls by slice, GA gates |
| [2026-12-03 S6b PR1 dialog groundwork](2026-12-03%20S6b%20PR1%20dialog%20groundwork.md) | Handover | What S6b PR 1 put in place (tab pattern, wide sheet, compact header, dirty plumbing, preview Escape, pending segment) and how S6b PR 2 / S6c use it |
| [2026-12-03 S6b PR1 tests](2026-12-03%20S6b%20PR1%20tests.md) | Tester's handover | Criterion → test map of S6b PR 1, the two open focus defects with their failing tests, how to run the tests |
