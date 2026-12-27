---
description: "Show Word files and presentations of a chat as PDF, with their layout, through iFinder's access service or LibreOffice."
audience: admin
type: how-to
---

# PDF Preview of Office Files

With a PDF conversion service, Word files and presentations open in a chat as they look in Office:
with pages, tables, headings and pictures. Without one, iHub shows the text of an uploaded Word
file, and offers only the download of a generated one.

The preview is off until you connect a service. iHub does not convert files itself.

## What users see

| File | With a service | Without a service |
|---|---|---|
| Uploaded Word file or presentation | the PDF, or the text when the conversion fails | the text the assistant reads |
| Generated Word file | the PDF | download only |
| Presentation made by iHub | iHub Slides, as before | iHub Slides |
| Any other generated presentation | the PDF | download only |

- Converted: `docx`, `doc`, `odt`, `rtf`, `pptx`, `ppt` and `odp`.
- Not converted: spreadsheets, because their print layout cuts tables into pages.
- An uploaded file needs its original. When only its text is kept, the text is shown
  (see [Chat and Task Files](chat-files.md)).
- People who open a shared chat do not get the PDF preview.

The same service makes the pictures when people check a
[document translation](document-translation.md#show-pictures-of-slides-and-pages).

The same service lets the assistant look at the presentations it makes and correct them before it
answers. This needs a model that reads images. See
[PDF generation → `view_slides`](pdf-generation.md#view_slides-the-model-looks-at-its-own-slides).

## Connect the access service of iFinder

You need iFinder 6.10 or later. Older versions cannot convert uploaded files.

1. Open **Admin → Integrations → Catalog** and install **PDF conversion**.
2. Enter the **Service URL**, for example `http://if-access:9611/access-api`.
3. Pick a credential under **Authorization** only if your service asks for a sign-in. The service
   URL must then start with `https://`: iHub does not send a credential over plain http, except to
   the same machine.
4. Select **Test**. iHub converts a small document and shows the result.

Users see the preview after they reload the page. To switch it off, disable the integration.

Two addresses need one more setting:

- A service on the same machine (`localhost`, `127.0.0.1`) needs its host in the list of allowed
  hosts under **Admin → Security** (`ssrf.allowedHosts`).
- A service with a certificate of your own CA works once the iHub server trusts that CA. If you cannot
  add the CA, skip the check for this host: that needs both `ssl.ignoreInvalidCertificates` and
  `ssl.domainWhitelist`. See
  [private certificate authorities](network-requirements.md#tls-inspection-and-private-certificate-authorities).

## Use another service, such as LibreOffice

Any service with the same endpoint works. Change the **Service URL** to switch; nothing else in iHub
changes.

```http
POST {serviceUrl}/v1/pdf?filename=document.docx&content_type=<media type>
Content-Type: application/octet-stream

<the file>
```

The service returns `200` with the PDF. For an error it returns a status such as `413` (too large),
`415` (type not supported) or `429` (busy). iHub does not ship a LibreOffice container.

If you run LibreOffice behind this endpoint:

- **Give each conversion its own profile folder** (`-env:UserInstallation=file:///tmp/<unique>`). Two
  conversions with the same profile block each other.
- **Match the limits.** Set **Conversions at the same time** in iHub to what the container can take. If
  other systems use it too, return `429` when it is full.
- **Plan memory for large presentations.** In our test, 60 photos took 18 seconds and 1.2 GB.
- **Expect small differences.** LibreOffice ignores the stored size of text that PowerPoint shrank to
  fit, so such text can look larger. Install the fonts your files use.

## Privacy and limits

- iHub sends the file and its type to the service, never its name or who asked.
- iHub does not store the PDF. The user's browser keeps it for up to a day. The PDF of a
  presentation the assistant looks at stays in the server's memory for up to five minutes.
- Only people who may open the file in the chat can get its PDF.
- **Timeout per file** in the integration's settings is 60 seconds, including the wait in the
  service.
- **Conversions at the same time** in the integration's settings is 4, for the whole iHub server. More
  files wait up to 30 seconds for their turn. After that, or when too many files wait, iHub shows the
  text of an uploaded file instead, and a message for a generated file.
- Raise the number only if iHub and the service have the memory for it. One running conversion of a
  large presentation can take several hundred megabytes in iHub.

## Check that it works

- **Admin → Integrations → PDF conversion → Test** shows what the service returned.
- The metric `ihub.outbound.request.duration` with `ihub.dependency.kind` = `pdf_conversion` has the
  number, duration and errors of the requests to the service, up to its first answer (see
  [Telemetry](telemetry.md)).
- The metric `ihub.pdf_conversion.wait.duration` shows how long files wait for their turn. Many
  entries with the outcome `refused` mean that the limit is too low for the demand.
- The server log has a warning of the component `PdfConversion` for every failed conversion, also
  when the service answers `200` without a usable PDF. The metric counts no error then.

## API

`?format=pdf` on a stored file returns its PDF:

- `GET /api/chats/{chatId}/files/{fileId}?format=pdf`
- `GET /api/chats/{chatId}/artifacts/{artifactId}?format=pdf`

| Status | Code | Meaning |
|---|---|---|
| 415 | `UNSUPPORTED_MEDIA_TYPE` | iHub does not convert this type of file |
| 413 | `PAYLOAD_TOO_LARGE` | the file is too large for the service |
| 502 | `PDF_CONVERSION_FAILED` | the service failed or returned no PDF |
| 503 | `PDF_CONVERSION_UNAVAILABLE` | no service is connected |
| 503 | `SERVICE_UNAVAILABLE` | the service is busy, or too many conversions run at the same time |
| 504 | `TIMEOUT` | the conversion took too long |

To connect a service with a different endpoint, write an integration of type `pdf-conversion`: see
[Building an Integration → PDF conversion services](integration-development.md#pdf-conversion-services).
