# Paused chats as v5.7.2 writes them

Synthetic chat documents in the shape v5.7.2 stored for a turn that waits:

- `pending-approval.json`: `toolApproval.pending`, a call held for an approval, with the
  transcript of the step that made it (`ChatService._storePendingApproval` of v5.7.2).
- `pending-connect.json`: `pendingConnect`, a call that stopped on a missing connection
  (`buildPendingConnect` of v5.7.2).

The interaction id and the times are set by the test (the interaction is raised again and the
record must not have expired). No customer data. Read by `server/tests/loop/resumeV572.test.js`.
