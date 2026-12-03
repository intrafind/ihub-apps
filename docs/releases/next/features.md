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
