# Operations: running document translation
Two operators wrote this. **A** runs one server without internet access, sometimes the Windows binary. **B** runs iHub on Kubernetes. Marks: **[M]**
measured by us, **[C]** checked in the code, **[W]** read on the web on 2026-12-23, **[E]** estimate, not measured.

## 1. What we would change in the brief
1. **There is no failover between replicas today.** The brief says "cluster-safe takeover". That covers the workers of one server only. A second
   server on the same `contents/` refuses to start, and a rolling restart is not possible (`docs/multi-server-deployment.md`, "One server per contents
   directory"). **[C]** B runs **one pod with several workers** and `strategy: Recreate`. Do not promise more in this feature.
2. **The model is the bottleneck, not the renderer.** A 100-slide deck renders in under 6 s **[M]**. A 200-page document asks a model for as much text
   as about 500 chat answers **[E]**. Limits, queue and quota belong into slice 1, before any renderer.
3. **The job queue does not limit concurrency for a person's runs.** `maxConcurrent` and `maxConcurrentPerUser` have no default and are marked
   `enforced: false` (`server/validators/runLimitsSchema.js:39-54`). `requestThrottler.js` is one waiting line per model without priorities. **[C]**
   Ten translations could fill the 25 model slots that chat uses.
4. **Save every finished batch.** The run journal rebuilds a chat transcript; it cannot continue a translation (`jobs/resume.js:20-48`). Shutdown
   waits 3 s, the primary leaves after 5 s (`RunExecutor.js:136`, `startup/primary.js:290`). **[C]**
5. **Use one fresh LibreOffice process per conversion.** The start costs little **[M]**, and nothing of one user's file can reach the next user's
   request.
6. **Exit code 0 means nothing.** A broken file returned 0 and no PDF. With tight memory, a slide lost its picture without an error. **[M]** The
   visual review would then show a wrong picture as the truth.
7. **Store the two PDFs, not page images**, and draw pages in the browser. `pdfjs-dist` is already in the client (`client/package.json:43`).
8. **Windows without containers gets no renderer in v1.** iHub must never start LibreOffice itself.
9. **Office only at first.** PDF pages can be shown without LibreOffice; writing PDFs is a later risk.

We agree with: a feature flag that is off, a renderer that is optional and separate, the fit check first.

## 2. What we measured
LibreOffice 24.2.7, 4 cores, generated files (text, charts, tables, 0.5 MB photos). Real decks with EMF graphics, SmartArt or video will be slower.
Memory is PSS over the process tree. The LibreOffice installed here has start-up self-tests turned off; a stock build may start more slowly.

| File | New profile | Used profile | Warm listener | Peak memory | Temp disk | PDF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 20 slides | 1.6 s | 1.5 s | 1.1 s | 219 MB | 4 MB | 4 MB |
| 50 slides (9 MB) | 3.0 s | 3.1 s | 2.5 s | 308 MB | 10 MB | 10 MB |
| 100 slides (19 MB) | 5.6 s | 5.8 s | 5.2 s | 455 MB | 20 MB | 20 MB |
| Word, 10 pages | 0.9 s | 0.5 s | 0.2 s | 189 MB | 0.7 MB | 0.1 MB |
| Word, 200 chapters | 2.4 s | 2.1 s | 2.4 s | 218 MB | 1.4 MB | 1.1 MB |
| Excel, 15,000 rows | 3.5 s | 3.1 s | not measured | 192 MB | 1.7 MB | 1.3 MB |

- **Warm saves about 0.5 s and grows.** The listener went from 83 MB idle to 947 MB after about 45 files.
- **Parallel, own profiles, 50 slides:** 1 → 3.0 s, 2 → 3.1 s, 4 → 4.2 s, 8 → 7.8 s wall time. That is 20, 38, 57 and 61 decks per minute. More
  processes than cores gain nothing. 8 processes used 1.8 GB.
- **Two runs on one profile:** the second ended with code 1 and no file. Every run needs its own profile.
- **Hanging process** (we froze it): `SIGTERM` did nothing. `SIGKILL` to the process group ended it at once. Killing only the `soffice` script left
  `soffice.bin` running.
- **Text bomb:** a 526 KB docx with 116 MB of XML ran 60 s without an end, 1.15 GB memory. iHub's `openPackage` refuses it (100 MB per part); a file
  just below that limit still passes.
- **Pixel bomb:** a 34 KB pptx with one 20,000 × 15,000 picture took 13 s and 1.14 GB. `openPackage` does not look at pixel sizes.
- **Memory limit per process (`RLIMIT_AS`):** at 1.5 GB, the pixel bomb wrote no PDF and returned code 0. At 1 GB it wrote a PDF **without the
  picture** and returned 0. Normal files passed at 1.5 GB.
- **Fonts:** with DejaVu only, 9 Word pages became 11. A German text box in Calibri needed 24 lines instead of 17, Japanese was all empty boxes.
  Arabic worked. Without Aptos, even the full set shows a substitute.
- **iHub side:** opening the 100-slide package took 104 ms in the calling thread. pdfium drew a 1,280 px page in 20–70 ms, but PNG encoding took
  100–200 ms per page in JavaScript, about 440 KB per photo-heavy page.
- **Linked pictures: not proven.** No request left LibreOffice, but this build has the http, WebDAV and CMIS providers removed on purpose, so the test
  says nothing about a stock build. Repeat it on our image.

## 3. The renderer
### Where it runs
In its own container, called **document renderer**. Never in the iHub image or process, also not as an optional path to a local `soffice`. LibreOffice
reads hostile files; the iHub process holds the encryption key and all chats. The security page lists about 50 LibreOffice advisories for 2026,
among them code execution, local file reads and an overflow in the OOXML text box import. **[W]** Plan for a break-in and make it worthless.

### Our own thin service, or Gotenberg?
| | Own thin service | Gotenberg 9.16.0, image `-libreoffice` **[W]** |
| --- | --- | --- |
| Licence | Ours; LibreOffice is MPL-2.0 | MIT; its LibreOffice binding is MIT too |
| Contents | Debian trixie-slim, LibreOffice `-nogui`, fonts, about 300 lines; 300–400 MB **[E]** | Go service, same Debian and LibreOffice family; 387 MB compressed |
| Isolation of files | New process and directory per file | Long-lived LibreOffice, restart after 10 files by default |
| Attack surface | One route, no URL input | Many routes; URL download and webhooks to turn off |
| Security record | None yet, ours to earn | 52 advisories listed, the 20 newest all from Nov/Dec 2026 |
| Updates | We rebuild for every LibreOffice fix | About two releases a week in December |
| Limits | Exactly ours (pages, pixels, time, memory) | Time, body size, queue; since 9.14 memory errors return 422 |

Advisories that matter here: a response sent to the **wrong request** after a hard timeout, SSRF through external pictures in a docx (CVE-2026-55229,
fixed in 8.34), SSRF through signed documents, work that goes on after a timeout. Fixed quickly, but A cannot update an air-gapped server twice a
week.

**Decision: our own image, `ghcr.io/intrafind/ihub-document-renderer`.** It fits "our own tools", and a fresh process per file removes the worst class
of errors. The price is real: **we own a weekly rebuild**. If nobody signs for that, take Gotenberg instead and say so in the docs. To keep that way
open, our service accepts the same small call: `POST /forms/libreoffice/convert`, multipart field `files`, returns a PDF. Test the iHub client against
both. Do not document Gotenberg as supported until someone tests each version.

LibreOffice version: Debian trixie has 26.8.3.1 in its security channel **[W]**. The 24.2 on our test machine is not a version to ship. The 26.2 line
has ended.

### What the service does per file
1. Check the bearer token (constant time) and the size while reading. Refuse above the limit with 413.
2. Take a slot, or a place in the queue (20), else 503 with `Retry-After`.
3. Create `/work/<random>/{in,out,profile,tmp}`. Name the input `in.pptx`; ignore the sent name.
4. Start `soffice` in its own process group with this profile, a clean environment without secrets, and limits for CPU time, file size and open files.
5. At the time limit, `SIGKILL` to the **group**. Also when the caller hangs up.
6. Success is only: code 0, exactly one output file, starts with `%PDF`, no "Error" on stderr, page count above zero. For pptx, page count equals the
   visible slides.
7. Return the PDF with the page count, missing fonts and LibreOffice version. Delete the directory in `finally`; clean `/work` at start.

### Hardening
| Threat | Measure |
| --- | --- |
| Linked pictures, SSRF | **No egress**: Compose network with `internal: true`, Kubernetes NetworkPolicy without egress rules, also no DNS. Remove the http, WebDAV and CMIS providers in a finalized registry file, as the build here does. iHub removes or blanks external relationships (all but hyperlinks) in the **render copy** and reports it |
| `file://` links, local reads | Nothing worth reading: no iHub volume, no other user's directory (one mount namespace or one uid per slot). `soffice` may be able to read the token, so it must allow conversions only and be used nowhere else |
| Macros, Java, Basic | iHub refuses `.docm/.xlsm/.pptm` in v1; registry: macros off, active content off, all finalized; no Java, no Base package in the image |
| ZIP bomb | Second check in the service: 5,000 entries, 200 MB in total, **30 MB per XML part** |
| Pixel bomb | iHub and the service read picture headers; above 50 megapixels the file gets no preview |
| Endless layout | 60 s per file, 500 pages |
| Break-out | Non-root (any uid), read-only root, `/work` and `/tmp` as tmpfs, drop all capabilities, no new privileges, default seccomp, no service account token, pids limit 256 |
| Someone else calls it | Token, no published port, NetworkPolicy: ingress from iHub only |

The token is stored like other secrets (`PLATFORM_SECRET_PATHS`). Calls go through `httpFetch()`, so the SSL whitelist works. The renderer address is
an admin setting, never user input. For Kubernetes, name its in-cluster address in the SSRF rules explicitly if the shared guard blocks private
addresses.

Do not use a tight `RLIMIT_AS`: it can drop pictures silently (section 2). Use the container memory limit with the pixel check in front. If the
container is killed for memory, all slots lose their file; iHub tries once more, alone.

### Fonts
- In the image: Liberation (Arial, Times, Courier), Carlito (Calibri), Caladea (Cambria), DejaVu, Noto Core, Noto CJK, Noto Emoji. All may be shipped
  (OFL, Apache-2.0, own free licences). Check each notice before release.
- Microsoft and company fonts may **not** be shipped. Admins mount them read-only at `/fonts` and restart. The font cache is built at start into
  tmpfs.
- The service compares the fonts named in the file with the fonts used. The review must say: "Preview uses a substitute for Aptos. Line breaks in
  PowerPoint can differ." Without that sentence, users will report false errors, or trust a preview that is wrong.
- The fit check in iHub needs the same font widths, also without the renderer. Ship a small table of widths, not fonts.

### Size and health
- **Default:** 2 slots, 2 vCPU, memory 3 GiB, `/work` 1 GiB, queue 20. tmpfs counts as memory. One slot more: plus 1 vCPU and 1.2 GiB. Rule: slots =
  cores. On a small server: 1 slot, 1 vCPU, 1.5 GiB.
- `GET /health`: process answers. `GET /ready`: a one-page file rendered at start and then every 5 minutes, with the result cached. Kubernetes
  restarts on `/health` only, else a full queue leads to a restart loop.
- iHub never depends on it for its own `/api/ready`. After 5 failures in a row, iHub stops asking for 60 s.
- Admin page: address, token, **Test connection** with a small deck that shows the real page, version and fonts.

### Upgrade and air-gapped delivery
- Own version with a contract number (`GET /version`). iHub states the lowest contract it needs. An older or newer renderer gives a warning, not a
  failure.
- CI: weekly rebuild, Trivy scan as for the iHub image (`docker-check.yml`), SBOM, provenance, a render test with golden pages. Publish amd64 and
  arm64; iHub's own image is amd64 only today (`docker-ci.yml:147`). **[C]**
- **A:** `docker save … | gzip`, check the checksum, copy, `docker load`, exactly as in `docs/marketplace.md:344`. Attach this archive to our
  releases, because A cannot pull. A clear statement on how old it may get: 90 days.
- **Windows:** a small Linux VM or WSL2/Podman with the container, called over the internal network. Without one: no page pictures. Say this in the
  first line of the docs page.

Compose sketch (final file: `docker/docker-compose.renderer.yml`):

```yaml
services:
  document-renderer:
    image: ghcr.io/intrafind/ihub-document-renderer:1
    read_only: true
    user: '10001:10001'
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    pids_limit: 256
    mem_limit: 3g
    cpus: 2
    tmpfs: ['/work:size=1g,mode=0700,uid=10001', '/tmp:size=64m']
    volumes: ['./fonts:/fonts:ro']
    environment: { SLOTS: '2', TIMEOUT_SECONDS: '60', TOKEN_FILE: /run/secrets/renderer_token }
    secrets: [renderer_token]
    networks: [renderer]      # internal: true; iHub joins this network too
```

iHub needs both networks. The secret file must be readable for uid 10001.

## 4. What works without the renderer
| Function | Without | With |
| --- | --- | --- |
| Upload, translate, checks, glossary, download | yes | yes |
| Fit findings per slide, automatic shrink | yes, computed | yes |
| Original and translation side by side as pages | no; list of segments with slide number and shape | yes |
| Model with vision compares pages | no | yes, if a vision model is set |
| PDF source (later slice) | yes, pdfium shows it | yes |

A renderer failure must **never fail a translation**. The job ends as done, the review shows "Preview not available" and a **Try again** button. This
is the most important rule in this report.

## 5. Load
### Models
Assumptions **[E]**: a 50-slide deck has 5,000 words, about 10,000 output tokens with ids and markers. A 200-page document has 80,000 words, about
140,000. One stream gives 40 tokens/s (the stub in `docs/sizing.md`).

| Job | Output | 1 call at a time | 2 at a time | 4 at a time |
| --- | ---: | ---: | ---: | ---: |
| 50 slides | 10,000 | 4 min | 2 min | 1 min |
| 200 pages | 140,000 | 58 min | 29 min | 15 min |

A person's run may take 60 minutes, an unattended one 30 (`runLimitsSchema.js:136,184`). A long document with one call at a time does not fit. Give
translation its own limit (default 120 minutes), and count progress, not time.

Defaults we ask for:

| Limit | Default | Why |
| --- | --- | --- |
| Jobs running, installation | 4 | Counts over all workers, in the existing pool records |
| Jobs running, per user | 1 | Fair; others wait with a visible place |
| Jobs waiting, per user | 5 | Then 429 with a clear text |
| Batches at once, per job | 2 | 4 × 2 = 8 calls: a third of the 25 slots |
| File size | 25 MB | As `uploads.quotas.maxFileBytes` |
| Words per file | 100,000 | Refuse **before** the first call; show the estimate |
| Repair attempts per segment | 2 | Then keep the original text and report it |

- The queue gives a slot to the next **user**, not the next job.
- Chat goes first. At minimum the feature's own cap of 8; better a low-priority class in `requestThrottler`. For several large jobs per day, use a
  second model entry with its own `concurrency`, or a night window.
- 429 from a provider: wait as told, keep the job, no failure for up to 15 minutes.
- Token budgets apply. Check the estimate against the rest of the day's budget at the start. If the budget ends halfway, **pause** and keep the work;
  do not fail.
- Vision review costs one call with two pictures per page. Off by default, only for flagged slides, 20 at most.

### Event loop and memory in iHub
- Opening, parsing, writing back and fit checks run in the document worker thread. That pool has 2 threads, 45 s and a queue of 20 per process
  (`renderService.js:20-23`), shared with chat's document creation. **[C]** Give translation its own lane of 1 per process, 1 GB memory, 120 s, and do
  not hold it during model calls.
- Never buffer page images in the main process. If the server must draw pages, do it in the worker.

## 6. Restart, takeover, rollback
| Event | Must happen |
| --- | --- |
| Normal restart | Job put back; next start goes on at the first unfinished batch |
| One worker dies | Another worker takes over (`takeoverMs`, 180 s); same rule |
| Server off for more than 30 min | Job would end with `RESUME_EXPIRED`. Finished batches stay; the user presses **Continue** |
| Third crash of one job | Ends after `maxAttempts` 2. This stops a poison file from killing workers forever |
| Renderer restarts | iHub tries again once, then "Preview not available" |
| Model down | Wait up to 15 min, then pause with **Continue** |

- One document per finished batch, written with the job's epoch (fencing), so an old holder cannot overwrite. A batch may be translated twice after a
  crash; that costs tokens, not correctness.
- Pin at the start: hash of the source file, model, glossary version, prompt version. Do not mix two models.
- Write-back always starts from the untouched original, so it can run again.
- `RECIPE_FIELDS` has no field for a translation id (`JobStore.js:115`). Add one; ids only, no file name.
- **Kubernetes:** `terminationGracePeriodSeconds: 30`, `Recreate`, one replica of iHub, PodDisruptionBudget does not help with one pod. Tell users
  about maintenance; jobs survive it.

**Rollback.** 1. Turn the feature flag off: no new jobs, running ones pause, finished files stay downloadable for their time. 2. Remove the renderer
address to turn off previews only. 3. Going back to an older iHub version: turn the flag off and drain first. The old version has no host for these
jobs and fails them (`RunExecutor.js:891`), and its cleanup does not know the files. Document the folder to delete by hand.

## 7. Storage, retention, backup
- Per job: original, translation, two PDFs, segments. A 50-slide deck with photos: about 9 + 9 + 10 + 10 + 1 = **40 MB**. Page images would add about
  44 MB for both versions at 1,280 px. That is why we do not store them.
- 100 such jobs per working day and 7 days of retention: about **20 GB**. With 90 days, as chats: about 250 GB.
- **Default 7 days** for finished jobs, setting on **Admin → Limits & retention**, group override later. PDFs are a cache: delete them after 24 hours
  and build them again. A failed job keeps its files 7 days too, for **Continue**.
- Show the date of deletion in the list. **Delete now** removes everything at once.
- Count the bytes against the user's 1 GB and the server's 50 GB. Refuse at upload, not after 20 minutes of work; reserve four times the file size.
  `evictOldestOriginals` must not delete a running job's file.
- Own namespaces, encryption at rest and S3 as for chat files. Add them to the user deletion. The cleanup reports runs and failures; a crash between
  file and record must leave nothing for ever (sweep for orphans).
- **Backup:** the export holds everything in `contents/` except `.backups` (`docs/admin-ui.md:856`). It would then hold 20 GB of translations. Leave
  PDFs out; offer to leave translations out. After a restore, old jobs must not start again: `resumeMaxAgeMinutes` covers that. The renderer needs no
  backup, only its settings and fonts.
- Translated files hold content. File names stay out of logs, metrics and spans.

## 8. Signals
New metrics, in `server/telemetry/metrics.js`. Every label from a closed set, others become `other`.

| Metric | Type | Labels |
| --- | --- | --- |
| `ihub.translation.jobs` | counter | `ihub.translation.outcome` (`done`, `done_with_findings`, `failed`, `cancelled`, `paused`), `ihub.translation.format` (`docx`, `pptx`, `xlsx`, `pdf`) |
| `ihub.translation.phase.duration` | histogram, s | `ihub.translation.phase` (`queue`, `read`, `translate`, `check`, `write`, `render`, `review`), `ihub.translation.format` |
| `ihub.translation.queue.size`, `…queue.oldest_age` | gauge, `max` over workers | none |
| `ihub.translation.segments` | counter | `ihub.translation.segment_outcome` (`ok`, `repaired`, `kept_original`) |
| `ihub.translation.findings` | counter | `ihub.translation.finding` (`overflow`, `shrunk`, `marker`, `number`, `untranslated`, `font`) |
| `ihub.render.requests` | counter | `ihub.render.outcome` (`ok`, `timeout`, `busy`, `invalid`, `memory`, `unreachable`) |
| `ihub.translation.storage` | gauge, bytes | none |
| `ihub.translation.cleanup` | counter | `ihub.translation.cleanup_outcome` (`ok`, `failed`) |

- Reuse: add `translation` to `RUN_JOB_KINDS` and `document_renderer` to `DEPENDENCY_KINDS`; both map to `other` today. **[C]** That gives duration,
  `error.type` and `ihub.dependency.up`. Model calls count through `LLMClient`.
- Target language is **not** a label from user input. If product wants it: the configured language list, else `other`.
- Spans: `translation.job` as root, one per phase, `document_renderer convert` as CLIENT. A resumed job starts a new trace with a link. Attributes:
  format, page and segment counts. No names, no text, no fonts named in the file.
- The renderer writes one JSON line per file: time, pages, bytes, outcome, trace id. It exposes `/metrics` for slots, queue and kills. If scraping is
  not possible, iHub's numbers are enough.
- Audit: feature on/off, renderer address changed, download by someone other than the owner.

**Alerts** (starting points, in `docs/observability/alerts/ihub-alerts.yaml`)

| Alert | Rule | Severity |
| --- | --- | --- |
| `IHubTranslationsFailing` | failed above 10% over 30 min, at least 5 jobs | warning |
| `IHubTranslationQueueStuck` | oldest waiting job above 20 min for 10 min | warning |
| `IHubTranslationQualityDrop` | `kept_original` above 5% of segments over 1 h | warning |
| `IHubRendererDown` | `ihub.dependency.up` 0 for 10 min, or no `ok` with requests | warning; never page at night |
| `IHubRendererTimeouts` | `timeout` + `memory` above 5% over 30 min | warning |

**Dashboard** `ihub-translation.json`, top to bottom: jobs per hour by outcome and format; queue size and oldest age; phase times p50/p95; model slots
in use, with chat's time to first word beside it; segments repaired and kept; findings per type; renderer outcomes and time; storage against the
limit. A has no Grafana: the same six numbers for 24 hours belong on the admin page.

## 9. Runbook
| Symptom | Check | Fix |
| --- | --- | --- |
| Jobs stay in "Waiting" | Queue age; are 4 jobs running? Log "calls waited for a free slot" | Wait; raise the model's `concurrency` only if the backend can take it |
| Chat got slow since launch | Dashboard: chat's first word beside translation slots | Lower running jobs to 1–2; use a second model; flag off as last step |
| "Preview not available" for all | **Test connection**; container state; `/ready` | Start the container; check token, address, network, certificate |
| Same, for one file | Renderer log by trace id: `timeout`, `memory`, `invalid` | Open the file in Office and save it again; split it; the translation is still valid |
| Preview shows boxes, or wrong line breaks | Font warning in the review | Mount fonts at `/fonts`, restart the renderer, render again |
| Picture missing in the preview | Linked picture? Notice in the review | Expected: links are not loaded. Compare with the original |
| Renderer restarts often | `OOMKilled`, restart count | Fewer slots or more memory; keep the pixel limit |
| Job failed after a restart | End code: `PICKUP_LIMIT`, `RESUME_EXPIRED` | **Continue**. `PICKUP_LIMIT` twice: set the file aside, report it |
| Disk above 85% | Storage per area; cleanup metric | Shorter retention; delete PDFs; then larger volume |
| Server does not start: other server on this directory | The boot record it names | Stop the old pod; wait 30 s; `Recreate` |

After every renderer update: run the test deck, compare the page count, look at one page.

## 10. Capacity examples **[E]**
iHub from `docs/sizing.md`; one GPU there served about 30 busy chat users, roughly 170 output tokens/s.

| Installation | Translations per day | Output tokens | Renderer | Extra for iHub |
| --- | --- | ---: | --- | --- |
| A: 200 employees, one server | 10 decks, 1 long document | 0.24 M | 1 slot, 1 vCPU, 1.5 GiB | 1 GiB memory, 5 GB disk |
| 1,000 employees | 50 decks, 5 long documents | 1.2 M | 2 slots, 2 vCPU, 3 GiB | 1 vCPU, 2 GiB, 15 GB disk |
| B: 10,000 employees | 500 decks, 50 long documents | 12 M | 2 pods with 2 slots | 2 vCPU, 4 GiB, 150 GB disk |

12 M tokens are about 20 hours of one GPU at 170 tokens/s: B needs **three more GPUs** if this falls into 8 working hours. The same day needs about
1,100 render calls plus re-renders: under two hours of one slot. Disk is with 7 days.

## 11. Pre-mortem: six months later it is a failure in operation
| What happened | Early sign | Prevent now |
| --- | --- | --- |
| Translations made chat slow; the feature was turned off | Chat first word rises with running jobs | Own cap of 8 calls, one job per user, load test with chat beside it |
| Nobody rebuilt the renderer; a known LibreOffice hole was used | Image older than 90 days | Named owner, weekly CI, age shown on the admin page, no egress |
| Previews were trusted but wrong (fonts, lost pictures) | Users report "looks different in PowerPoint" | Font notice, strict success check, golden pages |
| Disk full, all of iHub stopped | Growth above plan | 7 days, PDFs as cache, quota at upload, cleanup alert |
| One user's page appeared in another user's review | One report is enough | New process and directory per file, id checked on return, owner check on every download |

## 12. Pre-mortem: the launch day
| 09:00–17:00, what goes wrong | Prevention, with an owner |
| --- | --- |
| The announcement brings 300 uploads in one hour; the queue shows two hours | Pilot group first through group permissions; queue place and estimate visible; announce per department |
| The first file is a 150-slide deck with video and SmartArt | Test set of 30 real, cleared files before launch; supported list on the upload page |
| The small default model breaks the structured output | **Test model** button: 20 segments, must reach 98%; the app needs a chosen model |
| Renderer runs, but NetworkPolicy or a private certificate blocks it | **Test connection** in the checklist, done the day before, on production |
| The token budget of keen users is gone by 10:00 | Estimate before start, budgets checked, pause instead of failure |
| Launch before the holidays, nobody watches | Start on a Tuesday; both operators watch the dashboard for 48 h |

**Go only if:** kill test (worker, server, renderer) passed on the release build; 10 jobs beside the normal chat load keep the first word within 20%;
restore tested; renderer off tested; air-gapped install done by someone who did not build it; rollback rehearsed; the owner of the weekly rebuild has
a name.

## 13. Open questions
1. Who owns the renderer image and its weekly rebuild? Without an answer, the choice in section 3 changes.
2. Is one server per `contents/` acceptable for B at launch? We say yes, with clear docs.
3. Linked pictures and macros on the stock Debian build: we could not test them here. Must be a CI test of the image.
4. We did not run Gotenberg (no container here) and did not measure real customer decks.

## Sources
[LibreOffice security](https://www.libreoffice.org/security/) · [Debian package](https://packages.debian.org/trixie/libreoffice-impress-nogui) · [LibreOffice end of life](https://endoflife.date/libreoffice) (search summary only) · [Gotenberg releases](https://github.com/gotenberg/gotenberg/releases) · [advisories](https://github.com/gotenberg/gotenberg/security/advisories) · [settings](https://gotenberg.dev/docs/configuration) · [images](https://gotenberg.dev/docs/getting-started/installation) · [Dockerfile](https://raw.githubusercontent.com/gotenberg/gotenberg/main/build/Dockerfile) · [CVE-2026-55229](https://nvd.nist.gov/vuln/detail/cve-2026-55229) (search summary only)
