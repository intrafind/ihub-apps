# Scheduled tasks as v5.7.2 writes them

Synthetic task and run documents in the shape the scheduled-task runner of v5.7.2 stored: owner
snapshots without `capturedAt`, a run left `running` with the runner's lease (`execution`), a run
left `queued`, and a run waiting for an approval. No customer data. Read by
`server/tests/run/jobs/switchOver.test.js`.
