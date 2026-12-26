---
description: "Keep uploaded files, extracted text and artifacts in S3, and encrypt them on disk and in the bucket."
audience: admin
type: how-to
---

# Stored Files: S3 and Encryption

iHub can keep the files it stores in an S3 bucket instead of on local disk, and it can encrypt
every one of them before it is written. Both settings are in `contents/config/platform.json` and
need a server restart.

"Stored files" means the content iHub keeps for users:

- files uploaded to chats, scheduled tasks and projects, and the text extracted from them;
- artifacts that agents create;
- the evidence behind answers (the pages and documents a run read);
- website corpora;
- uploaded [company fonts](document-translation.md#upload-the-fonts-of-your-company).

Configuration, chats, run history and logs stay where they are (`contents/`). Agent artifacts of
the older agent runtime (`contents/data/agent-artifacts`) are not covered yet.

## Encrypt stored files

```json
{
  "storage": {
    "encryption": { "enabled": true }
  }
}
```

With encryption on, every stored file is encrypted before it is written, with its own random key.
That key is encrypted with the installation's master key, the key that already protects the
secrets in `platform.json` (see [Encryption Key Management](encryption-key-management.md)). Each
file is also bound to its name, so a file copied to another name does not open.

- **New installations have it on.** Existing installations keep their setting; it is off unless
  you switch it on.
- **Back up the master key.** Without `contents/.encryption-key` (or `TOKEN_ENCRYPTION_KEY`) the
  stored files cannot be read. iHub writes a key check object (`contents/data/.at-rest-keycheck`,
  or `_ihub/keycheck` in the bucket) and refuses to start with another key instead of failing on
  every file later.
- Keep `contents/data/.at-rest.json` too. It records that encrypted files exist on local disk,
  and later that every file there is encrypted. From then on iHub refuses a file on disk that is
  not encrypted instead of serving it.
- Back up `.at-rest-keycheck` together with the data. When `.at-rest.json` records encrypted
  files and the key check object is gone, iHub refuses to start with encryption on and asks you
  to restore it. It does not write a new one that would accept the wrong key.

### Switch it on for an existing installation

On local disk, files stored before the switch stay readable: iHub serves them as they are and
encrypts what it writes from then on. An S3 bucket that holds unencrypted files is different: a
server with encryption on does not start on it until they are encrypted. For a bucket, stop every
server, switch encryption on, run the command below, and only then start the servers again.

To encrypt the old files, stop every server and run:

```bash
npm run storage:encrypt -- --dry-run   # counts what would be encrypted
npm run storage:encrypt                # encrypts it
```

In the container image, which has no `scripts/` directory, run
`node server/storage/commands/run.js encrypt` instead. The command can be run again at any time:
it skips files that already are encrypted. When it reports **Result: complete**, it has recorded
the result, and iHub refuses plaintext files from then on.

## Keep stored files in S3

```json
{
  "storage": {
    "encryption": { "enabled": true },
    "blobs": {
      "provider": "s3",
      "s3": {
        "endpoint": "https://s3.example.internal",
        "region": "eu-central-1",
        "bucket": "ihub-files",
        "prefix": "production",
        "accessKeyId": "AKIA...",
        "secretAccessKey": "${IHUB_S3_SECRET_ACCESS_KEY}"
      }
    }
  }
}
```

Any S3-compatible service works: AWS S3, MinIO, Ceph, NetApp StorageGRID and others.
`IHUB_STORAGE_BLOBS_PROVIDER=s3` sets the provider for one environment instead of the file.

| Key                             | Default                     | Meaning                                                                  |
| ------------------------------- | --------------------------- | ------------------------------------------------------------------------ |
| `endpoint`                      | `https://s3.<region>.amazonaws.com` | The S3 service. `http://` only for `localhost`, or with `allowInsecureHttp` |
| `region`                        | `us-east-1`                 | The bucket's region                                                      |
| `bucket`                        | (required)                  | The bucket. iHub never creates one                                       |
| `prefix`                        | none                        | A folder in the bucket, for several installations in one bucket          |
| `accessKeyId`, `secretAccessKey` | (required)                 | Static credentials. The secret may be `${ENV_VAR}`; iHub encrypts it when the platform settings are saved |
| `forcePathStyle`                | `true`                      | `bucket` in the path, not in the host name. Set `false` for AWS virtual-host style |
| `allowInsecureHttp`             | `false`                     | Allow `http://` to a host that is not `localhost`                        |
| `maxObjectBytes`                | 128 MiB                     | Largest file iHub writes to the bucket; at least 1000                    |
| `connectTimeoutMs`, `requestTimeoutMs`, `operationTimeoutMs`, `maxAttempts` | 5 s, 60 s, 30 s, 3 | Time limits and retries of one call |

The access key needs to list, read, write and delete objects in the bucket (below the prefix) and
`HeadBucket`. iHub honours the proxy settings and `ssl.ignoreInvalidCertificates` with
`ssl.domainWhitelist` of `platform.json`, like every other outbound connection.

Use **one bucket or prefix per installation**. With encryption on, iHub refuses to start on a
bucket that holds files under another master key, or files that are not encrypted and no key
check object.

### Check the configuration before you restart

```bash
npm run storage:check          # or: node server/storage/commands/run.js check
```

It runs the checks a server start runs (configuration, endpoint, credentials, bucket, key, a test
object) without changing anything, and names the failing step with a code such as
`S3_CREDENTIALS_REJECTED` or `S3_BUCKET_NOT_FOUND` and what to do. `/api/health` reports
`storage.blobs` with the provider and the result of the last check.

### Move the files that are already on local disk

After the switch, iHub reads stored files only from the bucket. Stop the server and copy the old
ones:

```bash
npm run storage:copy-blobs -- --dry-run
npm run storage:copy-blobs     # or: node server/storage/commands/run.js copy-blobs
```

The copy never deletes or changes a file on disk and never overwrites an object in the bucket.
Every copy is read back and compared. It can be run again; it copies only what is missing. When
it reports **Result: complete**, run `npm run storage:check` and then delete the `blobs` folder of
the data directory yourself (`storage.filesystem.dataDir`, `contents/data` by default). Keep
`.at-rest.json` and `.at-rest-keycheck` next to it. If you copied with `--namespace`, delete only
the folders of the namespaces you copied.

If the files went to the bucket while encryption was off, switch encryption on and run
`npm run storage:encrypt`: until then a server with encryption on does not start on that bucket.

### Try it locally

`npm run s3:dev` starts a small S3 server for development on `127.0.0.1` and prints the settings
to paste into `platform.json`. It does not check credentials. Use it for development only.

## Several servers

Every server must use the same bucket, prefix and master key (`TOKEN_ENCRYPTION_KEY`). S3 takes
the stored files off the shared `contents/` volume; chats, run history and configuration still
need it. See [Multi-Server Deployment](multi-server-deployment.md).
