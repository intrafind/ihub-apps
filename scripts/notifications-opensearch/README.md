# Notifications in iFinder's OpenSearch: check script

Checks iHub's `opensearch` notification repository against iFinder's Notification Center. iHub
writes into iFinder's indexes, iFinder's own library reads and marks, and each side must see what
the other did. Background and findings: `concepts/notification-center/opensearch-storage.md`.

## What you need

- An OpenSearch (iFinder uses 3.10.1). Without iFinder's indexes, pass `--create-indexes`.
- For the check against iFinder's code: Java 21, Maven, and an iFinder checkout. `ifinder-check/`
  compiles `ifinder/notifications` and `ifinder/core/opensearch-repository-support` from that
  checkout with Maven Central only, so IntraFind's Nexus is not needed.
- `npm run install:all` in this repository.

## Run it

```bash
# Local OpenSearch, iFinder checked out next to this repository
node scripts/notifications-opensearch/check.mjs

# Another checkout, or a cluster with basic auth
OPENSEARCH_URL=https://cluster:9200 OPENSEARCH_USERNAME=… OPENSEARCH_PASSWORD=… \
  node scripts/notifications-opensearch/check.mjs --ifinder /path/to/ifinder

# Documents only, without iFinder's library
node scripts/notifications-opensearch/check.mjs --no-ifinder --create-indexes
```

The script writes only notifications of made-up users (`ihub-check-…`) and deletes them at the
end (`--keep` leaves them). It exits with 0 when every check passed.

The API tests of the repository run in the server tests when an OpenSearch is given:

```bash
NOTIFICATIONS_OPENSEARCH_TEST_URL=http://localhost:9200 \
  node --test server/tests/notifications/openSearchRepository.test.js
```

## A local OpenSearch without Docker

```bash
curl -sO https://artifacts.opensearch.org/releases/bundle/opensearch/3.10.1/opensearch-3.10.1-linux-x64.tar.gz
tar xzf opensearch-3.10.1-linux-x64.tar.gz && cd opensearch-3.10.1
printf 'discovery.type: single-node\nplugins.security.disabled: true\n' >> config/opensearch.yml
./bin/opensearch -d   # not as root
```

## Use it in iHub

**Admin → OpenSearch**: enter the connection, select **Test connection**, choose **In iFinder's
notification center (OpenSearch)** and save. It applies without a restart. In `platform.json`:

```json
"opensearch": { "url": "https://cluster:9200", "username": "ihub", "password": "ENC[...]" },
"notifications": { "storage": { "type": "opensearch" } }
```

Or the environment, which wins: `NOTIFICATIONS_STORAGE=opensearch`, `IHUB_OPENSEARCH_URL`,
`IHUB_OPENSEARCH_USERNAME`, `IHUB_OPENSEARCH_PASSWORD` or `IHUB_OPENSEARCH_API_KEY`.
