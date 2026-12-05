# Breaking Changes — Unreleased

## Upgrade checklist

**For:** admins · operators

Go through the lists, skip the lines that do not apply to you, and open the linked entry for the
details.

### Recommended

| Check | Affects you if |
| --- | --- |
| [Check your proxy URL patterns](#proxy-url-patterns-are-matched-without-the-query-string) | a proxy URL pattern matches text after `?` or `#`, or ends in `$` |

## Proxy: URL patterns are matched without the query string

**For:** admins · **Action:** recommended, only if a URL pattern matches the query string or ends in `$`

**Affects you if:** a pattern in **Admin → Security → Outbound Proxy** (`proxy.urlPatterns`) matches
text after `?` or `#`, such as `api-version=` or a full URL with its query, or ends in `$`.

Each pattern was tested against the whole URL, query string included, so text a user typed, such as
an iFinder search, could decide whether a request went through the proxy. Patterns now see the URL
cut at its first `?` or `#`; everything before it is tested as before.

The change works in both directions:

- **A pattern that matched only through the query now misses.** `openai\.azure\.com.*api-version=`
  no longer matches, so those requests go direct.
- **A pattern anchored at the end of the path now matches requests with a query.** `/models$`
  used to miss `/v1/models?stream=1`; now that request goes through the proxy.

**What to do:** rewrite query patterns to match the host or the path, for example
`openai\.azure\.com` instead of `openai\.azure\.com.*api-version=`. Check patterns ending in `$`
and confirm the requests they now also match should use the proxy.

**If you do nothing:** requests that matched only through their query string go direct instead of
through the proxy; where the network allows outbound traffic only through the proxy, they fail.
Requests to a path a `$` pattern names now use the proxy even when they carry a query.
**Learn more:** [Proxy configuration → `proxy.urlPatterns`](../../proxy-configuration.md#proxyurlpatterns)
