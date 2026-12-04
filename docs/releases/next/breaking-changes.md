# Breaking Changes — Unreleased

## Upgrade checklist

**For:** admins · operators

Go through the lists, skip the lines that do not apply to you, and open the linked entry for the
details.

### Before you upgrade

| Check                                                                                   | Affects you if                                                |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [Grant iFinder in projects](#projects-ifinder-items-in-projects-need-the-ifinder-grant) | a group narrows its integrations and uses iFinder in projects |

### Recommended

| Check                                                                                                      | Affects you if                                           |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [Let iHub read users' iFinder profiles](#ifinder-documents-open-only-in-a-search-profile-the-user-may-use) | users open iFinder documents outside the default profile |
| [Check the iFinder request timeout](#ifinder-requests-now-end-after-the-request-timeout) | iFinder takes longer than 30 seconds to answer some requests |
| [Check your proxy URL patterns](#proxy-url-patterns-are-matched-without-the-query-string) | a proxy URL pattern matches text after `?` or `#` |

## Projects: iFinder items in projects need the iFinder grant

**For:** admins · **Action:** required before upgrading, only if a group narrows its integrations

**Affects you if:** a group whose members use iFinder in projects lists single integrations in its
**Integrations** permission instead of `*`. The shipped groups grant `*`, so they see no change.

iFinder documents and saved iFinder searches in projects now need the iFinder grant, as the iFinder
tools in a chat already did. The **Integrations** permission must hold `*`, `ifinder` or
`com.intrafind/ifinder`.

- Without the grant, a project's iFinder pickers, adding or changing an iFinder item, and creating
  a smart collection return 403 `INTEGRATION_NOT_GRANTED`. Such a user sees no smart collections,
  so changing one answers 404, as for any project the user cannot see.
- A member without the grant can open a shared project, but its iFinder items are unavailable and
  iHub sends iFinder no request. A chat answers without them and does not name them. The project
  page still lists them by name.
- A document linked from another project is named after its original. Such a member does not see
  that name in a chat or in the link's details when the original is an iFinder item, or when iHub
  cannot check it for them because its project was deleted or is not theirs.
- Refused requests count as the security event `integration_not_granted`.

**What to do:** in **Admin → Groups**, add `ifinder` to the **Integrations** permission of each
such group.

**If you do nothing:** the members of those groups lose their iFinder documents in projects.
**Learn more:** [Projects → Who can read a project](../../projects-data-protection.md#who-can-read-a-project)

## iFinder: documents open only in a search profile the user may use

**For:** admins · **Action:** recommended, only if iHub cannot read your users' search profiles

**Affects you if:** users open iFinder documents found outside the default search profile, and the
server log (debug) shows `Could not read the search profiles of the user`.

A document's preview, download and details could open in a search profile the user was not offered.
They now open only in a profile iHub knows the user may use. This closes a gap, but some requests
that worked before are now refused with 403 `INTEGRATION_SCOPE_NOT_ALLOWED`.

- A document opens in the installation's default profile. When **Users may change the search
  profile** is on, it also opens in one of the user's own profiles on the allow-list; when it is
  off, granting `fi_ifinder_allow` does not open another profile.
- The profile an app pins or starts in also opens, but only when the request names that app and the
  user may use it. Attaching a document to a chat or a scheduled task of the app names the app, and
  so does refreshing the task's file before a run. iHub's previews, downloads and details do not
  name the app yet, so there a document in an app's profile outside the user's own profiles is
  refused for now. The iFinder project browser names the app once it ships.
- iHub no longer reads the document in the pinned profile instead of the one asked for.
- When iHub cannot read the user's profiles from iFinder, only the default profile opens, and an
  app's profile under the same condition. Before, any profile was passed on.

**What to do:** in iFinder, give users the feature `fi_ifinder_allow`, so iHub can read their
profiles.

**If you do nothing:** for those users, documents from other profiles do not open. Search still
works.
**Learn more:** [iFinder → Troubleshooting](../../iFinder-Integration.md#troubleshooting)

## iFinder: requests now end after the request timeout

**For:** admins · **Action:** recommended, only if iFinder answers slowly

**Affects you if:** iFinder takes longer than 30 seconds to answer a search, or longer than
60 seconds to send a document's text.

iHub did not enforce the iFinder setting **Request timeout (ms)** before: a slow iFinder kept a
request open as long as it took. Every iFinder request now ends after that time, 30 seconds by
default. Reading a document's text gets 30 seconds more, 60 seconds by default.

- A request that runs out fails with *iFinder request timed out* in a chat, and with
  `504 TIMEOUT` in a project's iFinder picker.
- A project's iFinder picker still waits at most 10 seconds, whatever the setting.

**What to do:** in **Admin → Integrations**, open the iFinder installation and raise
**Request timeout (ms)** if your iFinder is slow.

**If you do nothing:** searches and document reads that took longer than the timeout fail instead
of answering late.
**Learn more:** [iFinder → Installation fields](../../iFinder-Integration.md#ifinder-installation-fields)

## Proxy: URL patterns are matched without the query string

**For:** admins · **Action:** recommended, only if a URL pattern matches the query string

**Affects you if:** a pattern in **Admin → Security → Outbound Proxy** (`proxy.urlPatterns`) matches
text after `?` or `#`, such as `api-version=` or a full URL with its query.

Each pattern was tested against the whole URL, query string included, so text a user typed, such as
an iFinder search, could decide whether a request went through the proxy. Patterns now see only the
scheme, host, port and path.

**What to do:** rewrite such patterns to match the host or the path, for example
`openai\.azure\.com` instead of `openai\.azure\.com.*api-version=`.

**If you do nothing:** requests that matched only through their query string go direct instead of
through the proxy. Where the network allows outbound traffic only through the proxy, they fail.
**Learn more:** [Proxy configuration → `proxy.urlPatterns`](../../proxy-configuration.md#proxyurlpatterns)
