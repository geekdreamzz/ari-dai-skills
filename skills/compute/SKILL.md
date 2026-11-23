---
name: compute
description: Stage and manage Dataspheres AI compute jobs - the Media Studio queue the GPU runners claim from. Queue a picture, clip, song or render, follow it, read its outputs, cancel it. Use for any generation work for a datasphere instead of calling model vendors directly.
argument-hint: "stage <jobType> <params.json> <datasphereId> | list | get <id> | events <id> | wait <id> | cancel <id>"
---

# compute: the Dataspheres AI job queue

Every picture, clip, song and render the platform makes goes through one queue. A job is staged with
`POST /api/v2/compute/jobs`. The GPU runners attached to the platform claim jobs they can run, and the result lands in the
datasphere's Media Studio library.

Stage work through this queue rather than calling a model vendor yourself:
- the run shows in the space's Media Studio History;
- it is billed and governed like a person's run (for example, the cast rule rewrites a prompt that names no people);
- it runs on the runners, not on the machine you are typing on.

## Setup

Load `~/.dataspheres.env` (the same profiles as the `ari-dai-skills` skill). Two variables matter:

| Variable | What it is |
|---|---|
| `DAI_BASE` | API host: `https://dataspheres.ai` (prod) or your dev/tunnel host |
| `DAI_API_KEY` | the API key of the person the jobs run as |

The helper `queue.mjs` (Node 18+, no dependencies) reads them itself.

## Commands

```sh
node queue.mjs stage image.generate params.json <datasphereId> --key my-run-1 --wait   # stage, then wait for the result
node queue.mjs list --status active                                                      # what is waiting or running
node queue.mjs get <jobId>                                                               # one job: status, progress, outputs
node queue.mjs events <jobId>                                                            # its log, oldest first
node queue.mjs wait <jobId> --wait-min 60                                                # block until it ends
node queue.mjs cancel <jobId>                                                            # stop it (your own jobs)
```

REST, if you call it directly (Bearer `$DAI_API_KEY`):

| Method | Endpoint | What |
|---|---|---|
| POST | `/api/v2/compute/jobs` | `{ jobType, params, datasphereId, idempotencyKey? }` → 201 `{ ok, data: job }` |
| GET | `/api/v2/compute/jobs?status=active&jobType=&datasphereId=&page=` | your jobs, newest first (`{ jobs, total, page, pageSize }`) |
| GET | `/api/v2/compute/jobs/:id` | one job (404 if it is not yours) |
| GET | `/api/v2/compute/jobs/:id/events` | its user-facing log |
| POST | `/api/v2/compute/jobs/:id/answer` | answer a job that stopped with a `question` |
| POST | `/api/v2/compute/jobs/:id/cancel` | cancel it |

A job's fields: `status` (QUEUED, RUNNING, SUCCEEDED, FAILED, CANCELLED), `progress`, `progressMessage`, `placeInLine`,
`reason` (why it failed), `mediaId` (the library item), and `outputs[]` (`{ url, mime, kind? }`). Fetch an output's `url` from
`DAI_BASE` with the same Bearer header.

## Job graphs: a chain of jobs in one request

Stage a whole DAG with `POST /api/v2/compute/graphs` (helper: `graph-stage graph.json <datasphereId> --watch`):

```json
{ "label": "lighthouse", "nodes": [
  { "key": "still", "jobType": "image.generate", "params": { "prompt": "a lighthouse on a rocky coast at dusk, a keeper waving", "width": 1024, "height": 1024 } },
  { "key": "depth", "jobType": "image.depth",   "params": { "reference": { "$from": "still" } } },
  { "key": "big",   "jobType": "image.upscale", "params": { "reference": { "$from": "still" }, "scale": 2 } } ] }
```

How a graph runs:
- **Order:** nodes with nothing to wait for start at once, up to 4 open per graph. A node starts when everything it depends on has succeeded.
- **Wiring:** `{ "$from": "key" }` becomes that node's library result. `"as": "id"` gives the bare id; `"output": n` gives its n-th extra result. A `$from` counts as a dependency, and `dependsOn: [keys]` adds others.
- **Failure:** a failed node marks everything downstream SKIPPED; independent branches still finish.
- **Limits:** the whole graph counts as **one** open run, and it holds up to 24 nodes.
- **Refusals:** a bad graph is refused whole, with one `problems[]` entry per node and field. Nothing is created.

Reading and steering it:
- `GET /graphs/:id` returns one state shape: `status`, `progress`, counts per status, and `nodes[]` with `status`, `dependsOn`, `mediaId`, `outputs` and `reason`.
- `GET /graphs/:id/events?after=<cursor>` returns typed events, oldest first. Pass `next` back as `after`.
- `POST /graphs/:id/cancel` stops everything. `POST /graphs/:id/retry` re-runs what didn't succeed and keeps what did.
- `GET /api/v2/compute/workflows` lists every Media Studio workflow with its params schema, so you can build valid params without guessing.
- MCP / ARI tools: `list_media_workflows`, `stage_compute_job`, `stage_compute_graph`, `get_compute_graph`, `get_compute_graph_events`, `cancel_compute_graph`, `retry_compute_graph`, plus the single-job tools.

## Job types and params

`jobType` is one of the platform's compute types, for example:
- pictures: `image.generate`, `image.edit`, `image.upscale`, `image.angles`, `image.depth`
- clips: `video.generate`, `video.animate`, `video.swap`, `video.speak`
- music: `music.generate`, `video.music-video`
- assembly: `video.assemble`, `video.spark-render`

Each type has a strict param schema: an unknown field is refused with 400 before a job is made. The safest params are the
ones a Media Studio workflow sends. Pick the workflow, use its runner's `jobType` and `profile`, and fill in its fields.

A picture or clip input is `{ "kind": "media", "id": "<mediaId>" }`, the `mediaId` of an earlier job or a library item.

```json
{ "profile": "image-qwen-t2i-local-v1", "prompt": "A rain-soaked night market, a street-food chef at a wok, 35mm film still", "width": 1536, "height": 864, "seed": 7 }
```

## Rules that bite

- **Three open jobs per account.** A fourth is refused with `you already have N jobs waiting or running (limit 3)`. Wait for one to finish, then stage again. Do not fan out.
- **Use an idempotency key** on anything you might retry (`--key`, at most 120 characters). Staging the same key again returns the same job instead of making a second one.
- **`datasphereId` is required for media jobs,** and you must be a member of that space.
- **A refused stage is not a failure of the job.** `The dev API is restarting` and the limit message mean try again later. `FAILED` with a `reason` means the job ran and could not finish: read `events`.
- **Never stage jobs to test code.** Queue real work only; automated test runs belong in unit tests.
- **Captions are on by default** for video workflows that speak or sing (`captions: "off"` turns them off where the type takes it).

## Workflow: a set of pictures for an ad

1. Write each prompt with a stated, varied cast, then save one params file per picture.
2. Stage them one at a time with `--wait` and a key per picture (`ad-v1-p1`, `ad-v1-p2`, ...). Stay within three open jobs.
3. Read each result's `outputs[0].url` and download it with the Bearer header. Keep each `mediaId` for the next step (`image.depth`, `video.animate`).
4. Check `list --status active` before you stop, so you don't leave work running.
