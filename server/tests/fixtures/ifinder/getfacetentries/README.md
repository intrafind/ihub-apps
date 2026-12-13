# `getfacetentries` fixtures (derived, not recorded)

Answers of iFinder's internal searchbar API to
`GET /internal-api/v2/search?action=getfacetentries&…` for a folder (tree) facet, read by
`server/services/integrations/iFinderFacetEntries.js` (`parseFacetEntries`), slice S4b of the
iFinder project browser.

**These files were written by hand from the iFinder source and its unit tests. No iFinder
installation was asked for them.** A recording per supported iFinder version is slice S11's job,
before each pilot (implementation plan 6.2 and 5.2 "S4b"): S11 records one answer per version with a
test user, redacts names and paths, adds it here (one folder per version) and runs
`server/tests/iFinderFacetEntries.test.js` over it. If a recording fails the parser, the folder
facet of that version ships hidden (`capabilities.tree: false`). The redaction script of the plan
(`scripts/redact-ifinder-fixture.js`) is left to S11: nothing here is a recording.

## Where the shape comes from

Paths below `ifinder/webapp/service/src/` in the iFinder repository, at the state read on
2026-12-04 (`main`, 6.10.0-SNAPSHOT).

| What                                                                                                                         | Source                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The action is `FacetsMoreAction`, GET and POST share one handler, the body is read for `action` only                         | `main/java/com/intrafind/ifinder/searchbar/api/internal/SearchbarInternalAPIServlet.java:39, 57, 99-107, 130-141`; `SearchbarServletRequest.java:33-80` |
| The envelope `{ results: [...], systemData: { version } }`                                                                   | `main/java/com/intrafind/ifinder/searchbar/results/BasicResult.java`                                                                                    |
| A block's members, in this order: `facetname, datepicker, expanded, hasMore, hasMonolingual, hierarchical, termSort, facets` | `main/java/com/intrafind/ifinder/searchbar/handlers/FacetHitsHandler.java:218-245`                                                                      |
| An entry `{ count, term }`, `count` a string (`Facet.toMap`); the `application.keyword` facet adds `filetype`                | `FacetHitsHandler.java:320-332`                                                                                                                         |
| A folder entry's `term` is its last level only (`removeNodesFromValue`, only when the delimiter is not the first character)  | `FacetHitsHandler.java:121-142, 334-343`; `test/java/com/intrafind/ifinder/searchbar/handlers/FacetHitsHandlerTest.java:254-275`                        |
| A level without children, or only an empty term, is `results: []`                                                            | `FacetHitsHandlerTest.java:213-219, 254-262`                                                                                                            |
| Date facets follow as empty blocks with `datepicker: true`, always at the end                                                | `FacetHitsHandler.java:151-166`; `FacetHitsHandlerTest.java:315-333`                                                                                    |
| `hasMore` is true only when the facet's own filter is active: the `maxcount + 1` padding is sliced to `maxcount` first       | `FacetHitsHandler.java:84-94, 261-276`; `search/facets/FacetsConfiguration.java:149-151, 223-265`; `searchbar/action/FacetsMoreAction.java:19-39`       |
| An active folder filter in the raw path gives entries `{ count: "", term: <full path> }`                                     | `FacetHitsHandler.java:100-119`                                                                                                                         |

## The files

| File                                           | Request it stands for                                                              | What it shows                                                                                      |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `root.json`                                    | `sPath` blank (the root), no filter                                                | The top level, with a date facet's block after it                                                  |
| `node.json`                                    | `sPath=Wiki␟PSO`                                                                   | Children whose names hold `[`, `]`, `&`, `\|`, `*`, `?` and a leading `--`                         |
| `filtered.json`                                | `sPath=Wiki␟PSO`, `sFilter0=++application.keyword\|[PDF]`                          | The counts of `node.json` under a filter (a child without documents is gone)                       |
| `active-filter.json`                           | `sPath=Wiki`, with a filter on `navigationTree` itself                             | `hasMore: true` with two children: iHub does not read `hasMore`                                    |
| `paged.json`                                   | a level with 100 children                                                          | As many children as the default `limit` of E4: `complete: false`                                   |
| `empty.json`                                   | a folder without children                                                          | `results` holds only the date facet's block                                                        |
| `no-results.json`                              | a folder without children, no date facet                                           | `results: []` (`FacetHitsHandlerTest.testEmptyHits`)                                               |
| `filesystem-node.json`, `filesystem-leaf.json` | facet `NavigationTree`, terms `Filesystem␟node` (2) and `Filesystem␟node␟leaf` (3) | The two cases of `FacetHitsHandlerTest.testRemoveNodesFromHierarchical` as JSON                    |
| `unreadable-active-tree.json`                  | the raw path with an active folder filter                                          | `count: ""` and a full path as `term`: the parser refuses it (`shape` error, `reason: unreadable`) |

`␟` is U+001F, the separator of folder levels. The other answers the parser must refuse (no
`results`, a numeric `count`, a negative count, a block that is not hierarchical, …) are built in
the test itself.

The route tests do not read these files: the golden stand-in (`server/tests/golden/surfaces/ifinderStandIn.js`,
result-set member `facetEntries`) computes the same answers from a document corpus
(`server/tests/helpers/ifinderFolderCorpus.js`), and `iFinderFacetEntries.test.js` checks that the
stand-in answers `root.json`, `node.json` and `filtered.json` exactly.
