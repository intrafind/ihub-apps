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

Handover notes of built slices:

| Note | Slice | Main content |
| --- | --- | --- |
| [2026-12-03 S6a client contract (handover)](2026-12-03%20S6a%20client%20contract%20(handover).md) | S6a | What the API client, contract module, fixtures and mocks offer, how S6b uses them, and the choices S6a made where the plan was open |

| [2026-12-03 S3a filter compiler (handover)](2026-12-03%20S3a%20filter%20compiler%20(handover).md) | S3a | API of the filter compiler and the snippet builder, the iFinder query rules they rely on (with source anchors), the choices S3a made, and the AC → test map |
