---
description: "Use several CPU cores on one host with iHub's worker cluster."
audience: admin
type: how-to
adminPage: /admin/system-resources
---

# Scaling with Multiple Workers

iHub Apps runs a Node.js cluster so a single host can use multiple CPU cores
without breaking the streaming chat experience. Without a container memory
limit the default is **4 workers**; in a container the server sizes the worker
count and each worker's heap from the memory limit. This page explains how it
works, how to tune it, and what the trade-offs are.

## TL;DR

- **Default:** 4 workers, connections balanced round-robin. In a container
  with a memory limit, as many workers as fit (see
  [Sizing from the container](#sizing-from-the-container)), each with a V8
  heap limit of its share.
- **No stickiness required between workers.** Chat state that lands on the
  "wrong" worker is relayed to the right one over the cluster bus, so a single
  iHub instance is safe behind any load balancer — including a Kubernetes
  ingress with no session affinity.
- **Stickiness is still required between instances.** The bus rides
  `node:cluster` IPC and stops at the process tree, so running more than one
  replica or host needs cookie affinity at the load balancer — see
  [Kubernetes](#kubernetes) and
  [multi-server deployment](multi-server-deployment.md).
- **Dev scripts (`npm run dev`, `npm run server`):** pinned to `WORKERS=1` for
  fast reloads and straightforward debugging.
- **Override:** set the `WORKERS` (or `NUM_WORKERS`) environment variable
  before starting the server.

```bash
# Start with 8 workers on port 8080
PORT=8080 WORKERS=8 npm run start:prod

# Disable clustering entirely
WORKERS=1 npm run start:prod
```

> [!IMPORTANT]
> **Changed in this release.** Earlier versions pinned each client to one
> worker by hashing its TCP peer address. Behind a reverse proxy that address is
> the same for everyone, so one worker served all traffic while the rest idled.
> Routing is now round-robin by default and the old behaviour is opt-in via
> `STICKY_SESSIONS=true` — see [Connection routing](#connection-routing).

## Why clustering

Node.js runs a single JavaScript thread per process. A chat request that ties
up the event loop (large tool-call fan-out, JSON parsing of a big response,
CPU-heavy middleware) blocks every concurrent request handled by that
process. On a multi-core host this leaves CPUs idle while latency climbs.
Cluster mode runs `N` worker processes behind one listening socket, so each
core can make progress independently.

## The cross-worker problem

Chat streaming state is in-memory per worker:

- `server/sse.js` holds two `Map`s (`clients`, `activeRequests`) keyed by
  `chatId`.
- `server/actionTracker.js` is a `Node.js EventEmitter` whose events only
  reach listeners in the same process.

A browser opens an SSE stream on `GET /api/apps/:appId/chat/:chatId` and then
POSTs prompts to the same URL. Those are two separate connections, so with any
balanced scheduler they routinely land on different workers. If the GET is on
worker A and the POST on worker B, worker B has no `clients` entry for that
chat — tokens never reach the browser and cancellations silently drop.

There are two ways to fix that: guarantee the connections land together, or
stop requiring it. iHub used to do the first and now does the second.

### The cluster bus

[`server/clusterBus.js`](../server/clusterBus.js) gives workers two primitives,
both no-ops outside cluster mode:

- **Pub/sub.** A worker publishes a message and the primary forwards it. The
  primary never interprets payloads; it is a repeater.
- **Presence.** `clients`, `activeRequests` and `activeWorkflowExecutions` are
  `Map`s that announce their membership. The primary mirrors the resulting
  `chatId → worker` table into every worker, so any worker can answer "who holds
  this chat?" synchronously, without a round trip.

With that in place, `sse.js` delivers an event locally when it owns the stream
and relays it to the owning worker when it does not. The primary knows the
owner, so relayed events are addressed to that single worker rather than
broadcast. The same mechanism carries the three control paths that used to
assume co-location: aborting the LLM call when the browser disconnects or hits
stop, cancelling a chat-triggered workflow, and replaying workflow progress on
reconnect.

Affinity therefore becomes a performance detail rather than a correctness
precondition.

### Configuration changes

`configCache` is per-process memory, and an admin save is one HTTP request — so
it writes the file under `contents/` and refreshes exactly one worker's cache.
Under round-robin the next read goes to a different worker, which makes a saved
change look like it reverted on the following page load, and a deleted app stay
visible on every worker that did not handle the delete. It converged only when
the 5-minute TTL timer happened to fire, which is what made the symptom look
random.

[`server/configSync.js`](../server/configSync.js) closes that gap on the same
bus. Every explicit refresh — the calls admin routes make after writing a file —
announces the affected cache keys, and the other workers re-read those files
themselves:

- **Keys travel, not contents.** A worker receiving `config/apps.json` reloads it
  from disk. Shipping the loaded data would serialise every app definition
  through the primary on each save and would let a worker's memory diverge from
  the file that is the source of truth.
- **TTL refreshes stay silent.** Only explicit refreshes announce. Every worker
  runs its own timer, so announcing there would turn a quiet re-read into `N²`
  bus messages and disk reads.
- **Inbound announcements are coalesced** over a 25 ms window, because one save
  frequently touches several entries (platform + groups, a bulk app import).
- **A save returns after the other workers have it.** `refreshCacheEntry()`, which
  admin routes call after writing a file, asks each other worker to reload at
  once (no coalescing window) and waits until they have answered, for at most one
  second (`APPLY_TIMEOUT_MS`). The browser's next request goes to whichever worker
  the round-robin picks, so acknowledging the save while the others were still
  loading made most reads right after it show the old value (71 of 80 in a test
  with four workers), and a request that rewrote a stale copy of a file undid the
  save. A worker that is restarting or stuck delays that one save by up to the
  timeout; the save itself still succeeds, and the TTL refresh remains the
  backstop for a worker that missed it. Outside cluster mode there is nobody to
  wait for.
- **An older reload never overwrites a newer one.** The TTL timer, the provider's
  change event, a save and a relayed announcement can reload one entry at the same
  time, each reading the disk at its own moment. Reloads are numbered as they
  start, and one that finishes after a later-started reload has stored is dropped.
- **Wholesale reloads** — backup import, the admin cache flush — announce a
  single "reload everything" instead of enumerating keys, since each worker may
  hold a different key set.

Some subsystems keep live state derived from config that a cache reload does not
touch: the logger's transports, telemetry exporters, MCP client connections, the
usage tracker's cached mode. The route that wrote the file fixes those up in its
own process only, so [`server/configReloadHooks.js`](../server/configReloadHooks.js)
re-applies them on the workers that received the announcement. Each hook compares
the config slice it depends on against what it last applied, so a log-level tweak
does not rebuild telemetry exporters across the cluster.

`GET /api/admin/cache/stats` returns a `sync` block with this worker's
announce/receive/reload counters — hit it a few times in a cluster and you will
see one worker's `announced` matched by another's `received`.

Adding a new config write path? Call `configCache.refreshCacheEntry(key)` (or one
of the `refresh*Cache()` helpers) rather than `setCacheEntry` directly; the
announcement is attached to those. If you must write the cache directly, call
`announceConfigChange(key)` yourself.

### Connection routing

Because the bus removes the affinity requirement, connections are distributed
by Node's own round-robin cluster scheduler: workers share the listening socket
and each new connection goes to the next worker. The primary holds only the
bus.

`STICKY_SESSIONS=true` restores the previous router, in which the primary owns
the TCP socket and hands each connection to `sha256(remoteAddress) %
workerCount`. That is only meaningful when clients reach iHub directly — see
[Limitations](#limitations) — and chat no longer needs it. Reach for it only if
something outside the chat path in your deployment depends on connection
affinity.

Relevant code: [`server/clusterBus.js`](../server/clusterBus.js),
[`server/clusterSticky.js`](../server/clusterSticky.js) and the primary/worker
branches in [`server/startup/primary.js`](../server/startup/primary.js) and
[`server/startup/worker.js`](../server/startup/worker.js).

## Configuration

| Variable          | Default | Description                                                            |
| ----------------- | ------- | ---------------------------------------------------------------------- |
| `WORKERS`         | derived | Number of worker processes. `1` = no cluster. Unset: from the container memory limit, or `4` without one. |
| `NUM_WORKERS`     | derived | Alias of `WORKERS` (accepted for backwards-compat).                    |
| `STICKY_SESSIONS` | `false` | Pin each client to one worker by hashing its TCP peer address.         |
| `NODE_OPTIONS=--max-old-space-size=<MB>` | derived | V8 old-space limit of every process (`--max-heap-size` sets the whole heap). Unset: each worker gets its share of the container memory limit. |
| `IHUB_FORCE_BOOT` | unset   | `1` lets **one** start go on although another server seems to run on the same `contents/` directory; see [One server per contents directory](multi-server-deployment.md#one-server-per-contents-directory). Not a setting: remove it after that start. |

`WORKERS` is read **once at process start** by `server/config.js`. Changing
it at runtime has no effect — see [Why it is not in the Admin UI](#why-it-is-not-in-the-admin-ui).

### Sizing from the container

At startup the server reads the container's memory limit from the cgroup
(`/sys/fs/cgroup/memory.max`, or `memory/memory.limit_in_bytes` on cgroup v1;
`max` means no limit) and the CPU count (`os.availableParallelism()`):

- **Workers**, when neither `WORKERS` nor `NUM_WORKERS` is set:
  `(limit − 160 MB for the primary) / 1700 MB per worker`, at least 1, at most
  the CPU count and never more than 4. Without a limit: 4, as before. One
  worker means the plain single process, without a primary.
- **Heap per worker**, unless `--max-old-space-size` or `--max-heap-size` is
  given in `NODE_OPTIONS` or on the command line: each worker's share,
  `(limit − 160 MB) / workers`, minus 850 MB for what a worker uses outside
  its main V8 heap (the isolates of its worker threads, buffers, code),
  minus the young generation, passed to each worker as
  `--max-old-space-size`. Old space, young generation and the rest together
  stay within the share, so V8 collects garbage before the container reaches
  its limit instead of being killed by it. A single process keeps Node's own
  default, which already follows the container limit.
- **Young generation**: Node's own. Node sizes it from the container's
  memory limit, not from `--max-old-space-size`: 3 × 16 MB semi-space up to
  1 GiB, 3 × 32 MB up to 2 GiB and 3 × 64 MB = 192 MB above (measured with
  Node 24 in containers), and that is what the heap formula deducts. The
  server passes no `--max-semi-space-size` of its own; one you give in
  `NODE_OPTIONS` reaches the workers and is deducted instead (3 × its value).

Worker threads inside a worker (file extraction, project search, document
rendering) keep their own heap limits: V8's heap flags are process-wide and
would otherwise override them, so the server resets the flags after its own
heap is set up. Each thread also gets a 32 MB young generation (otherwise it
would take Node's container default, 192 MB above 2 GiB). The threads' memory
counts toward the 850 MB outside the heap.

When an explicit `WORKERS` leaves a worker less than 1,700 MB — or a heap flag
of yours leaves less than the flag's heap (old space plus young generation)
plus 850 MB — the workers do not fit: each still gets its share minus the deductions as heap (at least
256 MB), and the decision is logged as a warning naming how many workers fit
into the limit and how much memory the requested count needs, for example:

```
14 workers do not fit into the memory limit: 1305 MB each, a worker needs 1700 MB. At most 10 worker(s) fit into 18432 MB; 14 workers need 23960 MB. Lower WORKERS or raise the limit
```

An explicit setting always wins. The decision is logged once at startup:

```
Worker sizing: 2 worker(s) (memory limit), heap per worker 926 MB (memory limit) { shareMb: 1968, youngGenerationMb: 192, memoryLimitMb: 4096, cpus: 4 }
```

| Container memory limit | CPUs | Workers | Heap per worker | Young generation (Node's) | Fits |
| ---------------------- | ---- | ------- | --------------- | ------------------------- | ---- |
| none                   | any  | 4       | Node default    | Node default              | yes  |
| 1 GiB – 3 GiB          | any  | 1       | Node default    | Node default              | yes  |
| 4 GiB                  | 2+   | 2       | 926 MB          | 192 MB                    | yes  |
| 8 GiB                  | 4+   | 4       | 966 MB          | 192 MB                    | yes  |
| 8 GiB (`WORKERS=6`)    | 8    | 6       | 296 MB          | 192 MB                    | no (at most 4) |
| 12 GiB (`WORKERS=6`)   | 8    | 6       | 979 MB          | 192 MB                    | yes  |
| 16 GiB                 | 4+   | 4       | 3014 MB         | 192 MB                    | yes  |
| 18 GiB (`WORKERS=14`)  | 15   | 14      | 263 MB          | 192 MB                    | no (at most 10) |
| 24 GiB (`WORKERS=14`)  | 15   | 14      | 702 MB          | 192 MB                    | yes  |

Measured on Kubernetes without swap (14 workers, 2,000–2,500 users): a worker
uses 1.5–1.7 GB RSS under load, and that barely depends on its heap limit —
most of it is outside the main heap. 14 workers ran without an OOM kill in
24 GiB; in 18 GiB they were OOM-killed and about 4% of chat turns failed, in
14 GiB two thirds did. Plan about 1.7 GB per worker; prefer fewer workers (or
more memory) over squeezing more into the limit.

### Picking a value

- **Small dev box / single-user:** `1`.
- **Production host:** start with `min(cpuCores, 4)`. Profile and go higher
  only if CPU utilisation on all workers is sustained above ~70%.
- **Docker / Kubernetes:** leave `WORKERS` unset to have it sized from the
  memory limit (and capped at the CPUs the container sees), or match it to the
  CPU limit assigned to the container, not to the host's physical cores. A
  2-core container running `WORKERS=8` will thrash the scheduler.
- **Memory budget:** each worker holds its own copy of the config cache,
  loaded adapters, worker threads and in-flight state: about 1 GB RSS once
  started, 1.5–1.95 GB under load. The threads are one extraction thread and
  two project search threads (`projects.search.threads`), each with its own
  heap of up to `projects.extraction.memoryMb` (see
  [Projects](projects.md#platform-settings)); the search threads hold the
  worker's share of the project index cache. The derived sizing plans 1536 MB
  per worker and 160 MB for the primary.

## Startup behaviour

With `WORKERS > 1` the primary logs the sizing decision and its routing mode,
and each worker logs once when it has bound the shared socket:

```
Worker sizing: 4 worker(s) (default), heap per worker Node default (node default)
Primary process 1234 starting 4 workers { workerCount: 4, routing: 'round-robin' }
Cluster using round-robin connection scheduling; workers bind the port directly
Server is listening on all interfaces { port: 3000 }   x4, one per worker
```

With `STICKY_SESSIONS=true` the primary owns the socket instead, and you see the
old pair of messages plus the peer-address caveat:

```
Sticky cluster primary listening { host: '0.0.0.0', port: 3000, workerCount: 4 }
Worker ready for sticky connections { pid: 1245, workerIndex: '0' }
```

With `WORKERS=1` the server runs as a plain single process; it binds the port
itself, the cluster bus stays inactive, and you see the usual
`Server is listening on all interfaces` log.

### Cold start and generated keys

On the very first start of an installation, `contents/.jwt-private-key.pem`,
`contents/.jwt-public-key.pem` and `contents/.encryption-key` do not exist yet, so
every worker reaches the "generate and persist" branch of
`TokenStorageService` at the same time. Those writes now use exclusive create
(`flag: 'wx'`): the first worker to land wins and the others adopt the key from
disk, logging

```
Adopted RSA key pair created concurrently by another process
Adopted encryption key created concurrently by another process
```

Without that arbitration each worker kept the pair it generated itself, so a
token signed by one worker failed verification on the others — a logged-in user
got 401s on roughly `(N-1)/N` of requests — and a secret encrypted by one worker
could not be decrypted by any other. Seeing more than one
`Generating new RSA key pair` line per start, or intermittent
`Authentication required` right after a fresh install, is that failure.

Setting `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY` and `TOKEN_ENCRYPTION_KEY` explicitly
skips generation altogether, and is required anyway once you run more than one
replica — together with `JWT_SECRET`, which signs the sign-in tickets; see
[Sign-in tickets across instances](#sign-in-tickets-across-instances) and
[Cross-pod, not cross-worker](#cross-pod-not-cross-worker).

### Crash recovery

If a worker exits (crash, OOM, signal), the primary logs a warning with the
exit code, forks a replacement into the same slot, and resumes routing to it.
It also retracts every presence entry the dead worker held, so the survivors
stop relaying events into a process that no longer exists. The replacement
pulls a snapshot of the current presence table on startup rather than beginning
blind.

Clients whose SSE stream was held by the dead worker lose the connection and
need to reconnect — the browser's reconnect logic handles this, but any
mid-stream tokens are dropped. Note that the reconnect can now land on any
worker; the pending-workflow backfill is mirrored cluster-wide so a finished
workflow still fills in the chat bubble wherever the browser comes back.

### A worker that stops responding

Runs that outlive their request (scheduled runs, and chat answers with
`platform.runs.chatJobs` on, the default) show a sign of life every
`platform.runs.heartbeatMs` (45 s). A worker that sees no sign of life of a
run for `platform.runs.takeoverMs` (3 minutes, on its own clock, never by
comparing clocks) continues it from its journal, as after a restart; a run
that cannot be continued (`resumeMaxAgeMinutes`, `maxAttempts`: a takeover
counts as an attempt) ends as failed with the reason. `takeoverMs` is never
less than three heartbeats: a lower setting is raised at runtime, with a
warning in the log. The sweep that looks for such
runs runs every 30 seconds, or six times per `takeoverMs` when that is set
lower.

The worker that stopped responding may continue later (a `SIGSTOP`, a long
garbage collection, a blocked event loop). It is fenced: before every model
call, before every action that may change something, before it stores the
question or the answer, and before it gives back its place, it checks that
the run is still its own, and stops when it is not, or when that cannot be
read (a storage error). A run therefore ends once,
as the worker that continued it says. What the check cannot exclude is
described in [Background Runs](background-runs.md#a-server-process-that-stops-responding).

Keep `takeoverMs` at least ten times the longest pause a healthy worker can
have: a run whose worker pauses longer is continued elsewhere and stopped
where it was. Stop requests reach the worker that runs the answer over the
cluster bus, whichever worker received them.

A worker that ends (crash, `SIGKILL`) is noticed sooner: the primary reports
its exit, and its runs are continued at the next sweep without waiting for
`takeoverMs`. A worker that is stopped with `SIGTERM` puts its runs back
before it exits, and another worker continues them within seconds.

### Shutdown

`SIGTERM` / `SIGINT` on the primary forwards the signal to all workers and
then exits after a 5-second grace period. Use a process supervisor
(systemd, Docker, PM2, Kubernetes) to orchestrate rolling restarts.

## Limitations

### Uneven load with STICKY_SESSIONS behind NAT / proxies

This is the failure the default routing exists to avoid. It applies only when
you set `STICKY_SESSIONS=true`.

Sticky routing hashes the **TCP peer address** — the only client identity
available before any HTTP byte is parsed. Everyone arriving through the same hop
therefore lands on the same worker:

- **Behind a reverse proxy or ingress — i.e. most production deployments — that
  is all traffic.** One worker serves every request while the other `WORKERS - 1`
  processes stay idle, so the effective capacity is a single process no matter
  what `WORKERS` says. A saturated worker then looks like a dead server: requests
  queue, and health probes queue with them.
- Behind corporate NAT or a shared VPN egress it is every user on that egress IP.

`X-Forwarded-For` does not help: the sticky router runs at the TCP layer, in the
primary process, before any HTTP parsing. Neither would a JWT or a cookie — the
router has no HTTP bytes to read them from, HTTP keep-alive means one upstream
connection can carry requests from several different users, and anonymous
traffic carries no identity at all.

The primary logs the caveat once at startup whenever sticky routing is on with
`WORKERS > 1`. **The fix is to unset `STICKY_SESSIONS`**: chat no longer needs
affinity, and round-robin uses every worker regardless of what the peer address
looks like.

### Cross-worker relay cost

Relayed events cross the process boundary twice (producer → primary → owner) and
are JSON-serialised each way. Chat chunks are small, delivery is addressed
rather than broadcast, and in round-robin mode the primary has no other work —
but token traffic for cross-worker chats does pass through a single process.
With `WORKERS=N`, roughly `(N-1)/N` of chats are cross-worker.

If that becomes the bottleneck, give the one server more CPU and more processes (`WORKERS`).
More replicas on the same `contents/` directory are not possible with this
version: a second server on that directory refuses to start (see
[One server per contents directory](multi-server-deployment.md#one-server-per-contents-directory)).

### Worker-local state

The bus covers the chat path (SSE delivery, abort, workflow cancel and replay,
pending-finish backfill), live workflow and agent-run streams, MCP gateway
sessions, tool jobs (OCR), shared credential rate limits, provider throttling
and configuration invalidation (see [Configuration changes](#configuration-changes)).
Round-robin routing means requests from one user spread across workers rather
than landing on one; what remains worker-local:

- **Most rate-limit counters are per worker.** With `WORKERS=N` the effective
  limit for a given key is up to `N ×` the configured value. Size limits
  accordingly, or enforce them at the ingress. The Auth API and OAuth API
  limiters, which guard credentials, count across all workers. See
  [rate limiting](rate-limiting.md#several-worker-processes).
- **Voice connection caps are per worker** — see
  [below](#realtime-voice-websocket-and-workers).
- **The uploaded-files quota is shared.** The server-wide byte total of
  [chat and task files](chat-files.md#platform-settings-platformuploads) is a counter document in
  the `chat-files` namespace of the shared storage, adjusted with a compare-and-set, so every worker
  and instance enforces `maxServerBytes` against the same number.
- **Workflow engine state** is file-persisted with an in-process cache. A
  worker that is not running an execution re-reads its checkpoint on every
  read, so it can lag the running worker by at most one checkpoint.

Sign-in flows keep no per-worker session. OIDC login and the OAuth consent
screen carry their state in signed tickets and cookies; connecting an
integration (Office 365, Google Drive, Jira, Nextcloud, a per-user MCP server)
keeps a single-use flow record in the storage provider every worker shares
(`integration-oauth-flows`). Either way the request that finishes a sign-in can
land on any worker — or any pod sharing the `contents/` volume.

#### Sign-in tickets across instances

Workers of one process tree share the key material, so nothing needs configuring.
Several pods or hosts must agree on the two secrets a ticket depends on, or a
ticket issued by one is refused by another (an OIDC login or the OAuth consent
screen then fails; an integration sign-in needs the encryption key for its
stored PKCE verifier):

- **The signing secret** is the JWT secret. It comes from the `JWT_SECRET` environment
  variable, else from `auth.jwtSecret` in `platform.json`, else from the one generated
  into `contents/`. It signs these tickets even when users' tokens are RS256, so setting
  `JWT_PRIVATE_KEY` and `JWT_PUBLIC_KEY` does not cover it.
- **The token encryption key**, `TOKEN_ENCRYPTION_KEY` or `contents/.encryption-key`. The
  PKCE verifier of an integration sign-in is stored encrypted with it.

Set both explicitly and identically on every pod, or share the `contents/` directory
between them.

Any new feature needing cross-worker visibility should either use the bus
(`publish`/`subscribe` plus a presence map), persist to the shared `contents/`
directory, carry its state in a signed ticket or cookie, or stay strictly
per-request. Do not add `express-session`: its store lives in one worker. A JSON
file that several workers change goes through `server/utils/sharedJsonFile.js`
(locked read-modify-write); writing back a per-worker copy erases the other
workers' changes.

### Session failover

A chat's SSE stream lives on one worker for its lifetime. If that worker
crashes, the stream drops and the browser must reconnect (and the assistant
response in progress is lost). The reconnect can land on any worker and will
pick up correctly, but the in-flight response is gone. For true mid-response
failover you would need to externalise the SSE fan-out and the generation
itself; that is not planned.

### Cross-pod, not cross-worker

Everything on this page is scoped to workers **inside one process tree**. The
bus rides `node:cluster` IPC, so it does not span Kubernetes pods or hosts. Two
replicas still need session affinity at the ingress, or the SSE GET and the chat
POST can land on different pods with nothing to relay between them. See
[Kubernetes](#kubernetes) below and
[multi-server deployment](multi-server-deployment.md).

Making the bus cross-pod is a matter of backing `publish`/`subscribe` with Redis
instead of `process.send`; the interface was kept narrow for that reason. It is
not implemented.

## Kubernetes

Run **one replica per `contents/` directory** and scale it up with `WORKERS`.
A second replica on the same `contents/` volume refuses to start with this
version (see
[One server per contents directory](multi-server-deployment.md#one-server-per-contents-directory));
use the `Recreate` deployment strategy so the old pod stops before the new one
starts.

**Single replica, several workers.** Nothing special: set `WORKERS` to the pod's
CPU limit — or leave it unset and let the server size it from the pod's memory
limit — and leave routing alone. This is the case that used to collapse onto
one worker behind the ingress and no longer does.

```yaml
env:
  - name: WORKERS
    value: '4' # match the CPU limit, not the node's core count
resources:
  limits:
    cpu: '4'
```

**Probes.** After an unclean stop (a crash, an OOM kill) the next start can
watch the boot record for 30 seconds before it listens on `/api/health`. Give the
pod a `startupProbe`, so the liveness probe does not kill such a start and leave
the pod in `CrashLoopBackOff`:

```yaml
startupProbe:
  httpGet: { path: /api/health, port: 3000 }
  periodSeconds: 5
  failureThreshold: 24 # 120 s
livenessProbe:
  httpGet: { path: /api/health, port: 3000 }
readinessProbe:
  httpGet: { path: /api/ready, port: 3000 }
  periodSeconds: 10
```

**Several replicas (not supported by this version).** A second replica on one
`contents/` volume refuses to start, so this applies to earlier versions only.
The bus does not span pods, so the ingress has to keep a
chat on one pod. Cookie affinity at L7 is the mechanism — `sessionAffinity:
ClientIP` on the Service is **not** a substitute, since it keys on the ingress
controller's address and sends everything to one pod, reproducing the original
bug one layer up.

```yaml
metadata:
  annotations:
    nginx.ingress.kubernetes.io/affinity: 'cookie'
    nginx.ingress.kubernetes.io/session-cookie-name: 'ihub-affinity'
    nginx.ingress.kubernetes.io/affinity-mode: 'persistent'
    # SSE needs an unbuffered, long-lived upstream connection
    nginx.ingress.kubernetes.io/proxy-buffering: 'off'
    nginx.ingress.kubernetes.io/proxy-read-timeout: '3600'
```

Multiple replicas also required a shared `contents/` volume and identical
secrets across pods — see
[multi-server deployment](multi-server-deployment.md).

Set `trustProxy` to the real hop count so `req.ip` is the client rather than the
ingress; this fixes rate-limit and audit-log attribution — see
[rate limiting](rate-limiting.md#proxy-hops-and-the-rate-limit-key).

## Why it is not in the Admin UI

Worker count is an infrastructure setting, not a runtime setting, for two
reasons:

1. **No hot-apply path.** `cluster.fork()` happens once at startup. To change
   the count live you either (a) require a process restart — in which case an
   env var is simpler and more transparent, or (b) fork/kill workers on the
   fly, which drops every SSE stream and in-flight tool call on the affected
   worker mid-response. That is a poor experience.
2. **Scope mismatch.** Platform-level process concerns belong next to
   `PORT`, `HOST`, and SSL certificates — the deployment owner's domain. The
   Admin UI manages *content* (apps, prompts, models, groups), not the
   process topology.

If you want visibility without the foot-guns, add a read-only display in a
future "Server info" panel showing `WORKERS` alongside `PORT`, `HOST`, and
the Node version.

## Alternatives considered

| Option                                        | Status       | Notes                                                                                    |
| --------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------- |
| **Round-robin + cluster IPC bus (this page)** | **Shipping** | Even load behind any proxy; no new deps; relays per-chat events between workers.         |
| Plain round-robin, no bus                     | Rejected     | Breaks SSE streaming (per-worker in-memory state).                                       |
| Sticky IP-hash router                         | Opt-in       | `STICKY_SESSIONS=true`. Collapses onto one worker behind a proxy.                        |
| Sticky routing on a JWT or cookie             | Rejected     | The router sees no HTTP bytes; keep-alive multiplexes users onto one upstream connection; anonymous traffic has no token. |
| Redis pub/sub fan-out                         | Deferred     | Would extend the same bus interface across pods, plus clean failover. Adds Redis.        |
| PM2 cluster mode                              | Rejected     | PM2's built-in LB is round-robin — same SSE problem.                                     |
| Multi-instance + nginx cookie stickiness      | Compatible   | Works; recommended when fronting multiple boxes. Orthogonal to this feature.             |

## Realtime voice WebSocket and workers

The realtime voice endpoint (`/api/voice/realtime`, used by dictation and
transcription — see [Realtime Voice & Transcription](voice-transcription.md))
attaches per worker. A WebSocket rides a single TCP connection for its whole
lifetime, so whichever worker accepts the upgrade handles the entire session —
no routing coordination is needed under either scheduling mode. Two things to
remember when tuning:

- The voice connection caps (`platform.speech.realtime.maxConnections`,
  default 50, and `maxConnectionsPerUser`, default 3) are enforced **per
  worker process**. With `WORKERS=4` the instance-wide ceiling is 4 x 50
  concurrent voice sessions. Size `maxConnections` as *per-GPU budget /
  worker count*.
