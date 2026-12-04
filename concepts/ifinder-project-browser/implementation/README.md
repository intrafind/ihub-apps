# Implementation notes: iFinder browser for projects

**Date:** 2026-12-02

Two kinds of note for the [implementation plan](../2026-12-02%2007%20Implementation%20plan.md):

- **Role notes** (backend, frontend, QA, product, security): each role read the concept and the code on `main` on
  its own; the plan merges them. Where a note and the plan disagree, the plan wins (its section 2.3 lists the
  resolved conflicts).
- **Slice handover notes** (`YYYY-MM-DD S<slice> PR<n> …`), one per pull request: what the PR put in place, the
  decisions taken while building it, which test covers which acceptance criterion, and how to run the tests.
  Read the latest one for a slice before continuing it.

| Note | Role | Main content |
| --- | --- | --- |
| [backend.md](backend.md) | Senior backend engineer | Endpoint contracts, error model, limits, filter compilation, `getfacetentries` parser plan, telemetry, backend slices |
| [frontend.md](frontend.md) | Senior frontend engineer | Component tree, hook contracts, keyboard and focus model, error-code states, i18n keys, client slices |
| [qa.md](qa.md) | Senior QA and automation engineer | Test pyramid, recordings and anonymiser, stand-in, parity harness, accessibility, performance, charters, exit criteria |
| [product.md](product.md) | Senior product manager | Issue decision, success metrics, MVP cut line, rollout and go/no-go, release notes, docs, communication |
| [security.md](security.md) | Security specialist | Threat model, controls by slice, GA gates |

Handover notes of built slices:

| Note | Slice | Main content |
| --- | --- | --- |
| [2026-12-03 S6a client contract (handover)](2026-12-03%20S6a%20client%20contract%20(handover).md) | S6a | What the API client, contract module, fixtures and mocks offer, how S6b uses them, and the choices S6a made where the plan was open |
| [2026-12-03 S3a filter compiler (handover)](2026-12-03%20S3a%20filter%20compiler%20(handover).md) | S3a | API of the filter compiler and the snippet builder, the iFinder query rules they rely on (with source anchors), the choices S3a made, and the AC → test map |
| [2026-12-03 S6a client contract (handover)](2026-12-03%20S6a%20client%20contract%20(handover).md) | S6b | What the API client, contract module, fixtures and mocks offer, how S6b uses them, and the choices S6a made where the plan was open |
| [2026-12-03 S6b PR1 dialog groundwork](2026-12-03%20S6b%20PR1%20dialog%20groundwork.md) | S6b | What S6b PR 1 put in place (tab pattern, wide sheet, usage ownership, compact header, dirty and busy plumbing, preview Escape and text region, pending segment), how S6b PR 2 / S6c use it, criterion → test map, how to run the tests |
| [2026-12-03 S6b PR2 browser core (handover)](2026-12-03%20S6b%20PR2%20browser%20core%20(handover).md) | S6b | What S6b PR 2 built under `features/ifinder-browser/` (modules, hooks, components, i18n), how S6c wires it, the decisions taken, criterion → test map, what is left, how to run the tests, the chunk size |
