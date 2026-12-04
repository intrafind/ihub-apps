# Features — Unreleased

## Localization: the short product name reaches every text and the header

**For:** admins · **Available:** on by default

You can now rename "iHub" and "Apps" with two translation keys, and every text follows. The more
than 200 texts that said "iHub", such as "iHub is busy" or "the iHub server", now use the short
name. The header brand shows the short name and the second part.

- `product.nameShort` is "iHub", and `product.nameAdditive` is "Apps".
- `product.name` is built from the two. Override it as well to give the full name its own wording.
- The names of the Outlook add-in, the browser extension, the Nextcloud embed and the Copilot agent,
  and the default PDF watermark, follow the product name too.
- In the admin pages, these fields offer **Use the product name** or your own text.
- The upgrade switches the shipped texts in `ui.json` and `platform.json` to the keys. Texts you
  wrote stay.

**Where:** **Admin → Localization** (**Admin → Lokalisierung**).
**Learn more:** [Localization → The product name and tagline](../../localization.md#the-product-name-and-tagline)

## API: every response names its request

**For:** developers · admins · **Available:** on by default

Every response now carries an `X-Request-Id` header, and every error body carries the same id as
`requestId`. Quote it when you report a problem: the server log and the audit log hold the same id
for the request, so an admin finds what happened.

- iHub creates the id itself. An `X-Request-Id` header sent by a client is not taken over.

**Learn more:** [Error Responses](../../error-responses.md)

## Telemetry: see how projects and the iFinder pickers are used and where they fail

**For:** admins · **Available:** when metrics export is on

Projects count the items added and the reads that failed, with the reason
(`ihub.projects.items.linked`, `ihub.projects.items.unreadable`). The iFinder pickers count their
requests by outcome (`ihub.ifinder.browser.requests`) and their duration
(`ihub.ifinder.browser.duration`). An admin sees whether
users add iFinder content to projects, and whether a failed read comes from a missing grant, from
iFinder, or from a timeout.

**Learn more:** [Telemetry → Metrics](../../telemetry.md#metrics)
