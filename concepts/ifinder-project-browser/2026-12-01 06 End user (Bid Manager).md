# Miriam, senior bid manager: adding iFinder documents to an iHub project

> This is one role's view, written before the merge. The product owner's decisions and the merged
> concept are in [README.md](README.md); where they differ from this document, the README wins.

I'm Miriam. I'm a senior bid manager at an IT services company, and I'm not technical. I use iFinder every day and iHub's chat apps several times a day. I started using iHub Projects for tenders three months ago. Everything below is how I see it. Where I describe today's product, I went through the screens and their English texts step by step.

---

## 1. My job and my week

Right now I have three tenders open. The big one is "Stadtwerke 2026", a framework contract for IT operations with three lots. The deadline is in five weeks.

For a tender like that I need about **40 documents** in one place:

- **Contracts** from SharePoint, which I find in the profile "Verträge (SharePoint)": our framework contracts with similar customers, two or three SLAs, and the data processing agreement template.
- **Past offers** from the DMS: the three best offers for public utilities from the last two years, including the price sheets and our answers to the clarification questions.
- **Technical concepts** from Confluence, which I find in the profile "Technik-Wiki": operations handbook, monitoring concept, security concept, ITIL processes.
- **The tender itself**: the specification, the evaluation matrix and the forms. These come as a ZIP from the procurement portal, so I upload them.
- **My own drafts**, which I upload too.

Four colleagues join the project: a solution architect, a service delivery manager, a pre-sales engineer and a legal counsel. The pre-sales engineer adds technical concepts himself. Later a colleague from sales joins for pricing, and he is not allowed to see HR contracts or the subcontractor agreements.

What I do with the project: I chat with it. "Which SLA values did we offer the Stadtwerke Nord?", "Compare our standard response times with requirement 4.3.2", "Draft the answer to criterion B7 from our monitoring concept". The answers must be right, because a wrong number in an offer is a contractual risk.

My week: Monday I collect, Tuesday to Thursday I write and coordinate, Friday I review. When a new SLA version or a new reference is published in SharePoint, I want it in the project. Once we submit, I want the project to stay exactly as it was, because questions and negotiations come weeks later.

---

## 2. Walking through today's flow

### What I do now, document by document

On the project page I click **"Add item"**. A dialog opens with a row of buttons: Upload, Text, URL, Page, **iFinder document**, **iFinder search**, plus the cloud ones. Both iFinder buttons have the same magnifying-glass icon. The dialog always opens on **Upload**.

For one iFinder document:

1. Click **"Add item"**.
2. Click the **"iFinder document"** tab.
3. If the document isn't in my default profile, open the **"Search in"** dropdown and pick "Verträge (SharePoint)". That's two clicks. The dialog doesn't remember my last choice: every time it opens, it starts again with the default profile.
4. Click into **"Search iFinder"**, type, press Enter.
5. I get a **list of about 10 hits**. Each shows only the title, a technical file type like "application/pdf" and a long web address. There is no text snippet, no date, no author, no folder in plain words, and no preview. There is no "next page" either: if my document is number 11, I have to think of a better search.
6. Click the hit. Below the list it says "Selected: …".
7. Under the list are **"Name"** ("Optional; derived from the content when empty") and **"Pinned (always in the prompt)"**. I don't know what "the prompt" means here, so I leave both alone.
8. Click **"Add"**. The dialog closes.

That's **5 clicks plus typing for each document**, or 7 when I have to switch the profile, and more whenever I have to search again. For 40 documents:

- 40 times opening the dialog
- at least 40 searches
- **about 200 to 280 clicks**
- in my estimate, **60 to 90 minutes** of concentrated, boring work

### What annoys me

- **One document per round trip.** In iFinder I tick 15 results and click "Add to Smart Collection". In the same iHub dialog, the **URL** tab can find pages on a website and shows "Select all", "12 of 40 pages selected", "Already added" and "3 more fit into the project". So iHub can do this for some random website, but not for our own search engine.
- **No "already in the project" mark.** With 40 documents and a pre-sales engineer adding things in parallel, we add duplicates. I only see them later in the item list.
- **I can't tell the right version.** "Rahmenvertrag_final.pdf" shows up three times. In iFinder I would look at the folder, the date and the snippet, and open the preview. Here I have to guess, or open iFinder in another tab, find the document there and come back.
- **The profile resets.** I keep forgetting to switch it, then search in the wrong place and find nothing.
- **"iFinder search" is a black box.** It's a text field, the "Search in" dropdown and the sentence "The documents matching this query are read whenever the project is used." I can't see what it finds. I don't know if it's 5 documents or 500, whether old offers for other customers end up in it, or how to say "only PDFs" or "only this folder". In iFinder I'd click the filters on the left. Here I'd have to know some search syntax, and I don't.
- **I can't collect from a chat.** In a chat with iFinder, the answer lists its sources, and I can open, preview, attach or download each one. There is no "Add to project". So the best documents I find while chatting have to be searched again in the project dialog.

### Where I give up and work around it

I've seen colleagues use three workarounds, and I've used all of them:

1. **Download and upload.** I tick the documents in iFinder, download them, and drag 40 files into the Upload tab, which takes several at once and even a ZIP. It takes 10 minutes and it works. But the copies are frozen: when the SLA gets a new version, my project doesn't know. Worse, the copies have **no access rights any more**. If I share the project with my sales colleague, he can read the HR contract I uploaded. I only realised this weeks later. Big files also fail: the limit is 20 MB per file, and the tender specification is 35 MB.
2. **The smart collection trick.** In iFinder I tick results and use "Add to Smart Collection". In iHub I then create the project "as an iFinder smart collection". That's quick for the iFinder part. But that kind of project only takes iFinder documents, so my uploads (the tender ZIP, my drafts) don't fit. It holds at most 200 documents. Sharing has to be done in iFinder ("Share it in iFinder"). So now I have two projects per tender, and my colleagues ask which one is the real one.
3. **One by one**, as above, when there are only a few documents. Some evenings I just stop at 15 and take the risk.

---

## 3. What I expect

"Like in iFinder" means: my profiles with the same names, the filters on the left, snippets, a preview, ticking many results. "Like in the chat" means: the same profiles I choose there, and sources I can act on.

### Must

1. **Tick many and add them in one go**, across several searches and pages. I need to see "14 selected", "3 already in the project" and "26 more fit".
2. **The same search as iFinder.** My profiles under their real names, and the same hits in the same order. Filters for source, folder, file type, date and author. A snippet with my search words, the date, the folder path, and paging. If iHub shows different hits than iFinder, I stop trusting it.
3. **Pick the right version without leaving the dialog**: folder, date, last changed, author, and a preview of the first pages.
4. **My colleagues only ever see what they're allowed to see, and I'm told about it.** No hidden copies that get around the rights. Before I share, tell me in plain words that some colleagues can't open some documents.
5. **Nothing I picked gets lost.** Not when I switch the profile, not when I search again, not when one document fails. If 2 of 40 fail, show me which ones and why, and let me retry just those.

### Should

6. **"Add to project" from the chat sources**, and ideally from the iFinder results list too, right next to "Add to Smart Collection".
7. **A whole folder, or "everything like this", that stays up to date.** But only if I can see what it finds right now ("17 documents", with the list), limit it (for example "only from 2024 on" or "at most 30"), and see what is new since last week.
8. **Freeze for submission.** One click that keeps the documents exactly as they were on submission day.
9. **Remember me**: my last profile, my recent searches, and the documents I recently used in chats and previews.
10. **The item list should show where a document comes from** (profile, folder, date, who added it), not just a name.

### Nice

11. Suggestions while I type, and "Did you mean…", like in iFinder.
12. Paste a SharePoint or Confluence link from an email, and it's recognised as the iFinder document.
13. Bring in my iFinder favourites or an existing smart collection in one step.
14. A note when a linked document has changed: "SLA v3.2 replaced v3.1 on 14 Nov".

---

## 4. Scenarios to test any design against

| # | Scenario | What I expect to happen |
|---|----------|-------------------------|
| 1 | **"Add all PDFs from the folder 'Ausschreibung 2025/Angebote'."** I know the folder from the "Verträge (SharePoint)" profile. | I pick the profile and open the folder filter: Ausschreibung 2025 › Angebote. I tick "PDF" and see "23 documents, 3 already in the project". "Select all" gives 20, and I add them in one click. At most **6 clicks and under a minute**. I'm asked once whether it's "these 20 now" or "this folder, including new ones later". |
| 2 | **"Keep the project up to date with every new SLA."** | I search "SLA", filter on contracts, PDF, from 2023 on, and see the 17 matches **before** I save. Saving it as "stays up to date" shows "17 documents today" on the project. When the 18th SLA is published, I see "1 new since Monday" and can open the list. I can stop the updates on submission day. |
| 3 | **"Share the project with Jonas from sales, who has no access to HR contracts."** | When I add Jonas, I get a note: "Jonas can't open 4 of 41 documents." It doesn't name them to him. Jonas sees 37 documents and the line "4 documents are not available to you". His answers never use the HR contracts. Nothing was copied. I didn't have to rebuild anything. |
| 4 | **"I picked the wrong profile and want to switch without losing my picks."** I ticked 12 documents in "Technik-Wiki", then realise the next ones are in "Verträge (SharePoint)". | I switch profiles. My 12 ticks stay in the "selected" list, each showing which profile it came from. The search runs again in the new profile. I add 18 more. One "Add 30" at the end. |
| 5 | **"Find the document I used last week."** Last Tuesday I attached a "Rahmenvertrag Stadtwerke Nord" in a chat but forgot its name. | Next to the search there's "Recently used", with the documents from my chats, previews and projects in the last weeks. I find it in two clicks. Otherwise I search "Rahmenvertrag", sort by date, and filter on "changed in the last 30 days". |
| 6 | **"Which of these three 'Rahmenvertrag_final.pdf' is the signed one?"** | I see the folder path ("…/Stadtwerke Nord/unterschrieben"), the date and the snippet. I open the preview inside the dialog, see the signatures on the last page, tick that one, close the preview, and my search and ticks are still there. |
| 7 | **"Add the sources of this chat answer to my project."** The tender assistant answered with 5 iFinder sources. | I tick 3 sources under the answer, choose "Add to project", and pick "Stadtwerke 2026". 3 clicks, and I stay in the chat. If one is already in the project, it says so. |
| 8 | **"It doesn't all fit."** I select 40 documents, one is a 300-page scan and two are over the size limit. | **Before** adding, I'm told: "38 can be added, 2 are too large: [names]". After adding, I'm told in plain words when the project is too big to be read whole, for example "answers use the most relevant passages". No technical token numbers. |

---

## 5. Reaction to the strawman

### What excites me

- **Ticking many and a "selected" list that survives searching and switching profiles.** That alone would save me an hour per tender. "Basket" is fine if it looks like a shopping cart with a counter.
- **Snippets, dates, paging and a preview.** That's finally "like iFinder".
- **"Already in the project" marks.** They end the duplicates with my pre-sales engineer.
- **The profile as the first thing I choose**, with the names I know.
- **Folder browsing.** If it really looks like folders. Saying "browse mode (source → folder via facets)" means nothing to me, but clicking through "Verträge › Stadtwerke Nord › unterschrieben" does.
- **Seeing limits and rights before, not after.**

### What confuses me: the words

| Word | Do I understand it? |
|------|---------------------|
| **Profile** | Yes, but only if it's the same word and the same names as in iFinder. Today the dialog says "Search in", and the chat answer says "Found in …". Pick one word and use the iFinder names. |
| **Scope** | No. It sounds like a project-management word. Don't show it to me. |
| **Linked document** | Half. I think of a SharePoint link in an email versus an attachment. I'd understand **"Link (stays up to date)"** versus **"Copy (stays as it is now)"**. Careful: for a submitted offer, "live" is **not** what I want. I need the version I submitted. |
| **Live search** | It sounds like "results appear while I type". I'd understand **"saved search that updates the project"**, or **"keep adding new matches"**. |
| **Saved search** | Yes, if I can see what it finds right now and how many. |
| **Smart collection** | I know it from iFinder ("Add to Smart Collection"). But then I don't understand the difference from a project. Why choose where a document is stored? I want one place. If it has to exist, say why ("also visible in iFinder for colleagues without iHub"). |
| **Pinned (always in the prompt)** | No. What prompt? Maybe "always read first"? |
| **Cost / estimate** | Only in plain words ("too much to read at once"). Tokens mean nothing to me, and I don't pay for it personally. |
| **ACL / rights at read time** | Not the abbreviation. But "everyone sees only what they're allowed to see in iFinder" is exactly what I need to hear. |

### What I'd ignore

- An **up-front choice of "how documents enter the project"** before every add. I'd click whatever is preselected. Choose a sensible default (a link, which keeps the rights) and let me change it per document or per selection afterwards.
- Cost estimates in numbers.
- Autocomplete. I'd use it, but I wouldn't miss it.
- The browse mode, if it doesn't look like the folder tree I know from iFinder's filters on the left.

---

## 6. Pre-mortem: "Six months after launch I stopped using it"

| # | Why I stopped | How likely | How bad | What the team would notice first | What would have kept me |
|---|---------------|-----------|---------|----------------------------------|--------------------------|
| 1 | **The hits weren't the same as in iFinder.** Different order, fewer hits, a filter missing. So I went back to iFinder plus download and upload. | High | High: the whole feature becomes pointless | Few iFinder adds per session, but uploads of PDFs whose names match iFinder documents. iFinder open in a second tab. | The same profile, the same hits, the same filters. An "Open this search in iFinder" link, and the reverse direction too. |
| 2 | **An answer quoted the wrong version of a contract.** A linked SLA changed after we submitted, and the chat quoted the new value. Or the other way round: an old copy. | Medium | Very high: contractual risk, and I'd stop trusting answers altogether | Support tickets like "the answer doesn't match the document". People re-uploading files "to be safe". | The version and date on every document, "Freeze for submission", and a visible "changed on …" note. |
| 3 | **My colleagues saw errors or an empty project** because they lacked rights. Or worse, they saw something they shouldn't have. | Medium | High. In the second case, catastrophic (works council, data protection). | Many unreadable items for members but not for the owner. A complaint from the data protection officer. | A check when I share, a plain note for the colleague ("4 not available to you"), and never a copy that gets around the rights. |
| 4 | **The saved search pulled in junk**: 200 documents, offers from 2015, offers for other customers. Then an answer put the wrong customer's name into our draft. | Medium-high | Very high: embarrassing in an offer | Saved searches with huge match counts. Users deleting them within a day. | The list and count before saving, a date filter, a maximum, and "new matches since …" to review. |
| 5 | **Too slow.** Each search or page took 5 to 10 seconds, adding 40 showed a spinner for minutes, and when 3 failed I had to start again. | Medium | Medium | Dialogs closed without adding anything, and long times to add. | Fast paging, a progress count, and retrying only the ones that failed. |
| 6 | **Too complicated.** The first screen asked me for a mode, a profile, browse or search, and link or collection before I could type a word. | Medium | Medium | Users stay on the Upload tab. | One big search box like iFinder, with sensible defaults. Decisions only when they matter. |
| 7 | **The limits were invisible.** I added 40 documents, the answers silently used only "best passages", and the AI never saw half of the SLA annex. | High | High | Users asking "did it read document X?" in the chat. | Telling me which documents an answer used, and a plain warning when the project is too big to be read whole. |
| 8 | **Two worlds.** A smart collection in iFinder and a project in iHub, out of sync. Half my team worked in one, half in the other. | Medium | Medium | Duplicate projects and collections with the same tender name. | One list, one place. If a collection exists, it is the project and not a second copy. |
| 9 | **Profiles changed under me.** The admin renamed or restricted a profile, and my saved searches stopped working without telling me. | Low-medium | High (I only notice when answers get thin) | Saved searches failing again and again in the logs. | A clear note on the project ("profile no longer available, choose another"). |
| 10 | **Cramped on my laptop.** Filters, results, preview and the selected list all squeezed into a dialog on a 14" screen. | Medium | Low-medium | Short sessions. People zooming out. | A full-screen view, or a side-by-side layout that folds away the filters. |

---

## 7. Questions nobody asked me

- **What a "document" is for me.** The signed PDF, not the Word draft. Sometimes an email attachment. Sometimes a DMS version, not the latest.
- **Do I need the submission version frozen?** Yes, for clarification questions and audits, often three months after submission.
- **How long does a tender project live?** 5 to 8 weeks of active work, then 3 to 6 months of occasional questions, then it's archived. And how many run in parallel? 3 to 5.
- **Who adds documents?** Mostly me, the pre-sales engineer for technical things, sometimes the solution architect. Do we need to see who added what? Yes, so I know whom to ask.
- **Where do I start from?** Often not from a search but from **a link in an email** ("here's the current SLA: https://sharepoint/…"), or from **a chat answer**.
- **Are there documents that must never go to an AI?** Customer NDAs and things marked "Streng vertraulich". Should iHub warn me?
- **Language.** My profiles, folder names and documents are German. My colleagues use the German UI.
- **Would I rather add from iFinder itself** ("Add to iHub project" next to "Add to Smart Collection")? Honestly, probably yes, because I'm there all day anyway.
- **How many documents is "a lot" for me?** 40 is typical. A tender with several lots can be 150.

### Questions I did not ask the team

- When exactly is a linked document read again? Every chat? Once a day?
- Does the AI read the whole document or only pieces? How do I find out which?
- What happens to my project and the saved searches when I'm on holiday or leave the company? Whose rights does the saved search use then?
- Can the iHub admin read my project's documents?
- The other way round: if my pre-sales engineer adds a document I'm not allowed to see, do I see its name?
- Is there a quota per department or per person that I'll hit in the middle of a tender?
- Can I move documents from one tender project to the next (copy the project as a template)?

---

## 8. Decisions I made on my own

- I assumed that **iFinder documents in a project are read with the reader's own rights**, as the smart collection text says ("read with your own access rights"). I did not check what a colleague without access actually sees in the item list today.
- I assumed **40 documents per tender is typical** and set my own bar: **40 documents in under 10 minutes and under 30 clicks**.
- I assumed my profiles are named like "Verträge (SharePoint)", "Technik-Wiki" and "DMS Angebote", and that the profiles in iHub are the same ones I see in iFinder.
- I assumed **"folder" means the folder tree I see in iFinder's filters on the left**. I don't know if every source has one. Confluence has spaces and page trees, and the DMS has files and registers.
- I decided that a **frozen version matters more than "live" after submission**, and "live" matters more during preparation. One project needs both, at different times.
- I decided I'd **rather pick on one big screen** than in a small dialog, even if that means leaving the project page for a moment.
- I assumed my colleagues mostly have the same rights as me, except sales (no HR or subcontractor contracts) and external designers if we ever have them.
- I counted the clicks from what the current screens show: the dialog opens on Upload, starts again from scratch every time, shows about 10 hits and no paging, and closes after each add. The minutes are my own estimate.
- I read the English texts, but I and my colleagues use iHub in German. I assumed the German words will need the same care ("Profil", "Ordner", not "Scope").
- I left out the admin's project editor and how the admin sets up profiles. That's not my world, and I'd only notice it when something is missing.
- I assumed I don't care about cost in money or tokens, only about "does it fit" and "is it fast".
