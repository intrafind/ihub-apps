---
description: "Draft answers to a parliamentary inquiry from earlier published answers, with a source for every figure."
audience: user
type: how-to
---

# Draft answers to a parliamentary inquiry

The workflow **Parliamentary inquiry: draft answers** drafts an answer to each question of an inquiry. It uses answers that were published before and that iFinder can find. You get one report, in German.

The report holds drafts. You check, complete and approve the text. iHub sends nothing to anybody.

You see the workflow if your administrator has turned on workflows and iFinder, and your group may use them.

![The report on one question: the draft, what only the ministry can add, two answers that contradict each other, and the source of each sentence](assets/screenshots/parliamentary-answers-result.png)

## Start the workflow

1. Open **Agents & workflows** in the sidebar (**Workflows** when agents are switched off).
2. Select **Parliamentary inquiry: draft answers**.
3. Add one inquiry as a PDF, Word or text file. Its questions must be in German and numbered.
4. Enter the iFinder search profile that holds the earlier answers. Ask your administrator for its name.
5. Add filters if you want to narrow the search, for example to one ministry.
6. Start the workflow.

You can close the page. An inquiry can have up to 200 questions, and one run can take up to an hour. Only the first 8,000 characters of a question are used, and the report says when a question was longer. Split a long inquiry if it does not finish.

## Read the report

For each question, the report shows these parts:

| Part | What it says |
| --- | --- |
| **Entwurf** | The draft, written only from earlier answers. It can be empty. |
| **Nur das Haus kann ergänzen** | What no earlier answer says, such as newer figures. It names the last published value where there is one. |
| **Unterschiedliche Angaben in früheren Antworten** | Two earlier answers that give different values for the same thing. |
| **Belege** | The source and the quote for each sentence of the draft. |

iHub compares every figure in the draft with the quoted source: the value, the unit and the year. If a sentence does not pass, the model gets one more try. After that, iHub removes the sentence from the draft and tells you.

## What you must check yourself

- **Is the earlier answer the right one?** iHub reads up to five earlier answers per question. Open the sources in **Belege**.
- **Is the statement still true?** An earlier answer describes the day it was given.
- **Are there other contradictions?** iHub finds some, not all. It can also report a difference that has a good reason.
- **Are the questions complete?** Compare the number of questions with your inquiry, above all after a scanned PDF.

The figure check was tested with published answers of the German Bundestag. Other parliaments may write their answers differently.

## For admins: prepare the earlier answers

The workflow searches in iFinder with the rights of the person who starts it. The search profile must find the published answers.

The results are best with **one document per answered question**. Its text starts with these lines:

```text
Drucksache: 20/1234
Frage: 5
Datum: 2023-05-04
Titel: Kontrollen in der Musterbranche
Ressort: Bundesministerium für Beispiele
FRAGE:
Wie viele Betriebe wurden kontrolliert?
ANTWORT:
Im Jahr 2022 wurden 10.455 Betriebe kontrolliert.
```

- `Datum` is the day of the answer. iHub skips a document without a date.
- Keep each table row on a line of its own, with its column titles in the first row.
- iHub reads the first 20,000 characters of an answer.
- A whole printed paper works too, but less well: iHub cannot tell its questions apart.

Check the terms of the parliament before you index its answers. Some do not allow this use.

## Related pages

- [Workflows](workflows.md)
- [iFinder integration](iFinder-Integration.md#corpus-workflows)
