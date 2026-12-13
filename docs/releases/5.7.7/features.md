# Features — 5.7.7

## Chat: correct an answer while it is still being written

**For:** users · **Available:** preview, off by default

While iHub is still writing an answer, you can now send a correction or an extra detail, such as
"use the 2025 numbers instead". iHub reads it at its next step, before it asks the model again,
and the answer goes on.

![The chat input while iHub is answering, with a message that will be read at the next step](../../assets/screenshots/releases/chat-message-while-working.png)

- **Stop answer** and **Send** are two buttons, and Enter never stops the answer. **Send after
  this answer** (**Alt+Enter**) sends your message as the next message instead.
- Remove a waiting message with **×** until iHub has read it. Once read, it shows inside the
  answer as **Sent while iHub was working**.
- A message iHub cannot deliver comes back with **Copy to input**. A waiting message is lost if
  the server restarts.
- Only the chat's owner can send one. The Outlook add-in and the browser extension keep one stop
  button.

**Turn it on:** **Admin → Features → Messages while iHub is working**.
**Learn more:** [User Guide](../../user-guide.md#chatting)

## Chat: read-only tool calls run side by side

**For:** admins · **Available:** preview, off by default

A chat can now run the tool calls of one step at the same time when all of them only read. Three
web searches then take about as long as the slowest one.

- Up to four calls run at once, in chats, scheduled tasks and apps run over MCP or A2A.
- A step with a call that changes something, asks or needs an approval runs one call at a time.
- A call counts as a read only when the tool, its integration or an admin says so.

**Turn it on:** **Admin → Features → Read-only tool calls side by side**. Mark an action as a read
with its **Side effect** in **Admin → Integrations**. Workflow steps keep their own setting.
**Learn more:** [Tool calling → Read-only tool calls side by side](../../tool-calling.md#read-only-tool-calls-side-by-side-preview)

## EU AI Act: text watermark with iFinder's vLLM image

**For:** admins · **Available:** off by default

iHub now works with iFinder's vLLM image, which holds the watermark key itself. iHub asks the
model to watermark its answers and checks the watermark where the model runs.

![The Text watermark card on the EU AI Act page with the detectors and the detection thresholds](../../assets/screenshots/releases/eu-ai-act-text-watermark.png)

- Under **Admin → Models**, set **Output marking** to **vLLM watermark**. Nothing else is needed.
- An iFinder Model Gateway in front of the model checks it with the gateway's thresholds. Without a
  gateway, iHub uses its own, stricter thresholds.
- An optional **Detector URL** points to another endpoint, such as a standalone detector that also
  holds retired keys.
- **Admin → EU AI Act** has one **Text watermark** card with the detectors, their self-test and the
  thresholds from **Provenance settings**. **Verification** is now **Check an output**.

iHub's own key store is removed: see the breaking change about text watermark keys.

**Learn more:** [Text watermarking](../../ai-act-text-watermarking.md)

## Sign-in: the log says why a Windows sign-in was refused

**For:** admins · **Available:** on by default

When the domain controller refuses a Windows (NTLM) sign-in, the server log now says why. Before,
a wrong password and a sign-in blocked by LDAP hardening looked the same.

- The log entry `NTLM Auth: 403 Forbidden from express-ntlm` now has `ldapResultCode`,
  `adErrorCode` and a hint.
- Common codes: `80090346` (LDAP channel binding), `8009030c` (logon denied, for example NTLM
  blocked), `52e` (wrong password) and `775` (account locked out).
- The domain controller's full error text is not logged.

**Learn more:** [LDAP and NTLM → NTLM issues](../../ldap-ntlm-authentication.md#ntlm-issues)
