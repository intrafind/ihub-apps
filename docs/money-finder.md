---
description: "Find supplier invoices your company paid too much for, and prepare the letters that ask for the money back."
audience: user
type: how-to
---

# Find overpaid supplier invoices

The workflow **Find overpaid supplier invoices** compares your contracts and invoices with what your company paid. You get a report with possible claims. Each claim has the quotes that prove it, the calculation and a draft letter.

iHub sends nothing. You approve or reject the letters, and you send them yourself.

You see the workflow if your administrator has turned on workflows and iFinder, and your group may use them.

![The start dialog with two searches, the payment export and the company](assets/screenshots/money-finder-start-dialog.png)

## What it finds

| Claim | What happened |
| --- | --- |
| Paid twice | The same invoice was paid more than once. |
| Credit note never used | The supplier gave a credit note, and it was never deducted or paid back. |
| Billed twice | Two invoices charge the same delivery or service. |
| Price above contract | An invoice charges more than the contract that counted on that day. |
| Discount not taken | You paid within the discount period, but the full amount. |
| Yearly bonus missing | The contract promises a bonus for your yearly volume, and no credit note shows it. |
| Paid after the contract ended | The supplier charged for a time after the end of the contract. |
| Index clause not used | The index fell, so the price had to go down, and it did not. |

A claim needs a quote from the document. iHub looks up each quote in the text and calculates each amount itself. Then a second model call takes the side of the supplier and tries to refute the claim. Only what stands becomes a claim. If the documents do not settle a case, the report lists it as an open question, without a letter. Notes at the end of the report are cases that a fixed rule noticed and that the model saw no reason to ask about.

## Prepare the files

**Payment export (required).** Save it as CSV or text, 7 MB per file at most, which is about 100,000 payments. You can add two files, for example two years. If refunds are in a file of their own, both files need the column **Direction**. The first line of the table holds the column names:

| Column | Names it can have, for example |
| --- | --- |
| Payment date | `Zahldatum`, `Payment date` |
| Supplier | `Lieferant`, `Kreditorenname`, `Supplier` |
| Invoice number or payment text | `Rechnungsnummer`, `Verwendungszweck`, `Reference` |
| Amount | `Betrag`, `Amount`, or two columns such as `Soll` and `Haben` |
| Direction (optional) | `S/H`, `Soll/Haben`, `Direction` |

- Export **payments only**, and the refunds you received. Do not export the invoice postings of a ledger: iHub would read them as payments or refunds.
- German and English dates and numbers both work. If a column can be read in two ways, the run stops and tells you what to change.
- Only payments in euros are checked. The report counts the others.

**Index values (optional).** You need them only for contracts with an index clause. Save a CSV file with the columns `Name`, `Monat` and `Wert` (or `Name`, `Month` and `Value`). Write the name of the index as the contract does.

## Start the workflow

1. Open **Agents & workflows** in the sidebar (**Workflows** when agents are switched off).
2. Select **Find overpaid supplier invoices**.
3. Select **Search for contracts** and choose an iFinder search that finds the contracts, amendments, price lists and terminations. Give the search a name you recognise.
4. Select **Search for invoices and credit notes** and choose a search that finds these.
5. Add the payment export and, if you need them, the index values.
6. Enter your company as it stands on the invoices. The letters use this name.
7. Choose the language of the report and start the workflow.

You can close the page. iHub tells you in **Notifications** when it needs your answer.

> **Tip:** Start with one supplier. You see faster whether the searches find the right documents.

## Check the claims and approve the letters

The workflow stops and shows you every claim with its proof, then the draft letters.

1. Read the warning at the top, if there is one. It says what was not read.
2. Compare the quotes and the calculation of each claim with the documents.
3. Change the letters where you need to. To leave out a letter, delete it with its two marked lines (`=== F01 … ===` and `=== F01 END ===`).
4. Select **Approve**, or **Reject** if you want no letter at all.

The report then lists all claims. Only the claims you approved have a letter.

## What limits the result

- **One run reads at most 1,000 contract documents and 1,000 invoices or credit notes.** This is not enough for a whole archive. Run the workflow for one supplier, or one group of suppliers, at a time.
- **Give each run all documents of its suppliers.** If an amendment, a credit note or a refund is missing, a claim can be wrong. Do not split one supplier over several runs.
- **You see only what your own iFinder rights allow.** The report cannot name documents that are hidden from you.
- **Very long documents are read only in part**: contracts after 200,000 characters, invoices after 100,000.
- **A model reads the documents. It can miss something, and it can be wrong.** A short report does not prove that nothing was overpaid. Compare each claim with the documents before you send a letter.
- **It was tested with made-up documents only.** How much it finds in real archives is not known yet.

The report says how many documents were found, read and left out. It also names the lines of the payment file that could not be read.

## Your data

- The documents are read with your own rights. Their text goes to the model that your administrator has chosen for workflows.
- iHub keeps the run with your payment files, the text of the contracts and invoices it read, and the report. They are deleted with the run. A run that has ended is deleted when the storage time your administrator set is over. A run that waits for your answer stays until you answer it. To remove it earlier, delete it under **Workflow runs**.
- The report is a draft for your finance team. It is no legal advice. Check deadlines and claims with your legal team before you send a letter.

## Related pages

- [Workflows](workflows.md)
- [iFinder Integration](iFinder-Integration.md)
