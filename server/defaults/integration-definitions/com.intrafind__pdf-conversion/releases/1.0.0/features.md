# PDF conversion 1.0.0

- First version of the built-in PDF conversion (`type: pdf-conversion`), installed once as `pdf-conversion`. Once installed, Word files and presentations of a chat have a PDF preview.
- The service URL (`serviceUrl`) is required, e.g. `http://if-access:9611/access-api`. A URL without a path gets `/access-api`.
- The access service needs iFinder 6.10 or later. Another service with the same endpoint (`POST /v1/pdf`) works too.
- An optional credential of type secret is sent as the `Authorization` header.
- User file names are not sent to the service.
