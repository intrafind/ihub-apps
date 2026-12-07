# Features — Unreleased

## Projects: iFinder documents with unusual ids can be added

**For:** users · **Available:** on by default

Some iFinder sources give documents ids with spaces, quotes or brackets, such as Confluence Data
Center or custom ids of the iFinder Indexing API. You can now add these documents to a project, read
them in a chat and download them. Before, iHub refused many of them.

- iHub sends each id to iFinder as one exact value, as iFinder does itself. It never matches other
  documents.
- Ids with `/` or over 100 characters also fit a smart collection.
- Ids with a line break, another control character or an invisible character (such as a
  zero-width space or a text-direction mark), ids of spaces only and ids over 1,024 characters are
  still refused.
- With iFinder 6.9 or older, the text of such a document may not be found. Details and the download
  work.

**Learn more:** [iFinder → Document ids](../../iFinder-Integration.md#document-ids)
