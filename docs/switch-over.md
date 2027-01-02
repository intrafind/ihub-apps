---
description: "Move assistants from custom GPTs, Copilot Studio, Langdock, Open WebUI or LibreChat to iHub, and check what gets lost."
audience: admin
type: how-to
adminPage: /admin/switch-over
---

# Switch-over from other AI products

With the switch-over, you turn assistants of another AI product into iHub apps. You upload an export.
iHub shows what each assistant becomes, and lists every value that is lost or left for you to do.
After the import, you can compare the answers of the new app with the old ones.

- **Default:** off. This is a preview.
- **Where:** **Admin → Features → Switch-over from other AI products** (`features.switchOver`). The
  page is **Admin → Switch-over**. In German: **Admin → Umzug**.
- **Who may use it:** full administrators and content administrators. Every one of them sees every
  uploaded export. Only the person who uploaded an export, or a full administrator, can delete it. Only a
  full administrator can import connections.
- **Restart:** not needed.
- **Impact:** iHub keeps what it read from an export, encrypted, until you delete it. A comparison
  sends each question to a model and counts towards your own usage limits.
- **Undo:** turn the feature off. Imported apps, projects and connections stay and keep working.

> **Preview:** The switch-over was not yet tested with the export of a real customer. The reader for Langdock follows its API documentation and was never checked against a real
> export. Read the report closely.

## Before you start

Turn on **Projects** and **Integrations** under **Admin → Features** first. Without **Projects**, files
and web pages are lost. Without **Integrations**, iHub creates no connections. If the export has
skills, turn on **Agent Skills** as well. You add the skills by hand after the import.

Then get the export from the other product:

| Product | What to upload |
| --- | --- |
| Custom GPTs (ChatGPT) | The responses of the Compliance API as JSON files, with the knowledge files. The plugin ZIP that OpenAI creates works too. Add `conversations.json` to compare answers later. |
| Microsoft Copilot Studio | An exported solution as a ZIP file, or a ZIP file of a workspace folder with `.mcs.yml` files, also one with the folders `behaviors` and `capabilities`. |
| Langdock | The responses of the Langdock API as JSON files, with the knowledge files you downloaded. |
| Open WebUI | The JSON files of the export buttons for models, tools, prompts and skills. Add the ZIP files of the knowledge bases and the notes you downloaded. |
| LibreChat | The agents as JSON, from the API or the database, with their files. Add `librechat.yaml` and exported chats if you have them. `librechat.yaml` alone works too: each model spec with instructions becomes an app. |

**Do not wait too long with custom GPTs.** OpenAI's FAQ says that the deferral for large customers
ends on 28 February 2027. Look up details that the export lacks in ChatGPT before that date.
Check with OpenAI which date applies to your contract.

**A custom GPT that you have only as files** works too. Upload one GPT at a time:

- one text file with the instructions, called `instructions.txt` (`.md`, `.toml` or no ending work
  too)
- if you have them, files called `name`, `description` and `conversation starters`
- one OpenAPI file for its actions (`.json` or `.yaml`). If there are more, iHub takes the one that
  your `config.json` names, or the one that holds the operations of all others
- its documents, which become knowledge; code and data files such as `.py`, `.csv` and `.json` work too
- if you have one, a `config.json` with the name, description, conversation starters and capabilities

One single `.md` file is enough if it has headings such as **Name**, **Description**,
**Instructions**, **Conversation starters** and **Capabilities**. A TOML, JSON or YAML file with
these fields works in the same way. A README or a licence file is left out. The report says so, and
names the settings the README has words for.

If the folder holds a full and a short version of the instructions, iHub takes the one that its name,
its folder or a setup document marks as the one to paste into ChatGPT. Without such a mark, it takes
the longest one that fits the 8,000 characters of a GPT. The report shows the other one. If a list in
your files names the other one as knowledge, it becomes knowledge.

If several files could be the instructions, iHub takes the most likely one. The report names the
others and says that this is an assumption. iHub refuses the upload only if no file is more likely
than the others, or if the files belong to several GPTs.

A document with a name such as `Trips_Conversation_Starters.md` becomes knowledge. If its list is
clear, its entries also become the conversation starters of the app. The report says so.

If the same document is in the upload twice, the app gets it once.

If only a part of a file is in the app, the report says how much. It shows the rest, so you can add
what matters by hand.

**A skill or a plugin is no custom GPT.** If one lies beside the instructions of the GPT, only the
GPT becomes an app. The report names the skill or plugin and says what was not taken. A folder that
holds only a skill becomes an app too, and the report says that this is an assumption. To keep it as
a skill, add it under **Admin → Skills** instead.

The report says what iHub assumed, for example the name of the GPT, and which settings it did not
find. Look those up in ChatGPT.

## Upload an export

1. Open **Admin → Switch-over**.
2. Under **Files of the export**, choose one ZIP file or up to 20 single files.
3. Under **Language of the assistants**, choose the language the assistants are written in. iHub does
   not translate them.
4. Select **Upload and read**.

![The upload form with the size limit and the files each product needs](assets/screenshots/switch-over-upload.png)

Nothing is imported yet. The files may have 200 MB together. This limit replaces the installation's
own request limit (`requestBodyLimitMB`) for this upload. A reverse proxy in front of iHub can still
refuse the upload, so raise its limit if needed. See the
[Reverse Proxy Guide](production-reverse-proxy-guide.md).

iHub reads an export in a separate process with its own limits: up to 1.5 GB of memory and 5 minutes. In
a container, it takes at most a third of the container's memory. Others can go on working meanwhile.

iHub keeps up to 50 exports. Delete one to make room.

## Read what gets lost

The page counts every line of the report and sorts it into five groups:

| Group | What it means |
| --- | --- |
| **Lost** | iHub does not have this after the import. |
| **To do by hand** | You have to finish this yourself, for example add a sign-in. |
| **Changed** | This is in iHub, but in another form. |
| **Moved** | This is in iHub as it was. |
| **Not needed** | Details such as numbers and dates that do not change what the assistant does. |

**Lost** and **To do by hand** are open when you arrive. Lines with the same reason stand together. If
there are many, the button says how many more there are.

![The lost lines of an export, grouped by reason](assets/screenshots/switch-over-report.png)

A line can stand for many values, such as everything about who could use an assistant. A button such as
**Show all 17 values** opens them, each with its place in the export. The list holds up to 5,000 values
of a line. The number always counts all of them.

![A line of the report with its values opened](assets/screenshots/switch-over-values.png)

Select **Details** next to an assistant to see its instructions, files, connections and its own
report. Select **Download the report (CSV)** to work on the list with others.

The page and the CSV file come in the language of your iHub, English or German. Names and values from
the export stay as they are. Some error messages are still in English.

Seven things to know when you read the lines:

- `••••` stands for a key, a password or the e-mail address of a person. You see an address only where
  you need it to give access again.
- For a damaged API description of a custom GPT, the report shows the names of its fields, its
  operations and the line of the first error. It hides most values, because they can be keys.
- The report hides the preset of a field called token, key or code, unless the API says that it is
  ordinary. The integration does not get it either. The report always shows the name of the field.
- The value of a setting can stand outside the export. The report then names the setting and the place:
  an environment variable of Power Platform, or the `.env` file of a LibreChat server.
- A text with `${NAME}` is **Changed** to `$ {NAME}`. iHub would otherwise put a setting of your server
  in its place.
- A text file in the older Windows encoding is **Changed**: iHub saves it as UTF-8, so umlauts stay
  readable.
- Something that applies to every assistant, such as how to share apps, stands in the report once.

Before the import, the report is a plan. After it, the report says what really happened. For example,
a file that iHub could not read moves to **Lost**, with the reason.

## Import the assistants

1. Clear the checkbox of each assistant you do not want. The report then shows only the rest.
2. Under **Models**, choose which iHub model replaces each old one. This part shows only if the export
   names models.
3. Under **Sign-in of the connections**, choose a stored credential, or leave **Add later**. Below each
   choice you see the address the connection leads to. It comes from the export, so choose a credential
   only if you know the address. You create credentials under **Admin → Credentials**.
4. Read the losses, then select **I have read what gets lost and what is left to do.** If you change
   your choice of assistants or credentials, you have to select it again.
5. Select **Import**.

![The import form names the number of losses and asks for a tick before the import](assets/screenshots/switch-over-import.png)

- Each assistant becomes an app that is switched off. Nobody sees it until you publish it.
- Its files and web pages become a project of the app.
- Every connection is created switched off. The result names each one. Open it, check its address, test it
  and switch it on.
- If one assistant fails, the others are still imported. iHub removes what it already created for the
  failed one, and you can import it again. If something cannot be removed at once, the page names it and
  iHub tries again.
- If you delete an imported app, you can import the assistant again. This creates its project and
  connections a second time. The page names the earlier ones, so you can delete them.
- iHub does not take over old chats, owners or who an assistant was shared with.

Next, select **Open the app**, check it, and publish it. See [Apps](apps.md).

## Compare the answers

Compare before you publish. The new app answers the same questions as the old assistant, and you rate
the answers without knowing which is which.

1. Select **Compare answers** next to an imported assistant.
2. Use the questions from the export, or select **My own questions** and enter up to 100. Without an
   old answer, there is nothing to rate. iHub takes the first 100 questions of an export. For the
   rest, start another comparison and select **Only questions that were not compared yet**.
3. If you want a second opinion, choose a model under **A model rates too**. It does not know which
   answer is which either.
4. Select **Start the comparison**. You can leave the page while it runs.
5. For each question, select **A is better**, **Both are equally good** or **B is better**. A rating is
   final.

![Two answers named A and B, with three buttons to rate them](assets/screenshots/switch-over-rating.png)

You see which answer is which after you have rated all questions. **Show which is which** shows it
earlier, but then you can no longer rate the rest. Below the answers you also see which model
answered.

![The result: how often the answers of iHub were better, equal or worse](assets/screenshots/switch-over-result.png)

**What the result tells you:** it is a sample, not a proof. iHub does not promise the same answers as
the old product. Another model, other search and other tools lead to other answers. Read the answers
that are rated as worse, and change the app before you publish it.

**Actions that need an approval are refused in a comparison**, because nobody is there to approve
them. Such an answer can be worse than the same answer in the chat.

**An answer that is cut short does not count.** You see it, but nobody rates it, and it is in no
result. These limits apply to one answer:

- **Time:** 10 minutes. One call of a model has the same time as in the chat.
- **Length:** the maximum output of the model, and 40,000 characters.

**Who can see a comparison:** full administrators, and content administrators who may manage its app.

## What iHub stores

- **Encrypted, until you delete the export:** what iHub read, the files it unpacked, the report, and the
  questions, answers and ratings of comparisons. iHub does not keep the uploaded files themselves.
- **In the [audit log](admin-ui.md#audit-log):** who uploaded, imported, compared or deleted.
- **To know who may delete an export:** a code made from the user ID of the person who uploaded it. It
  holds no name.
- **Not recorded:** who gave a rating.

Exports can hold personal data, such as old chats. Delete an export when you are done: select
**Delete** on **Admin → Switch-over**. The apps, projects and connections stay.

## If something goes wrong

| You see | What to do |
| --- | --- |
| "A reverse proxy in front of the server refused the upload because of its size." | Raise the size limit of the proxy, or upload fewer assistants at a time. |
| "This export holds too much to read at once." | Leave out files you do not need, or upload the export in parts. |
| iHub cannot read the export | Compare your files with the table under [Before you start](#before-you-start). Upload the files as the product created them. |
| "This export is too much to read at once." | Leave out old chats, or upload the assistants in parts. In a small container, give iHub more memory. |
| Another export is being read | Wait a moment and try again. |
| "Model … cannot run …" | The app needs something this model does not have, such as tools. Choose another model. |
| "A failed import left something behind …" | Wait a minute and load the page again. If it is still there, delete it by hand with the link. |
| "Only a full administrator can create connections." | Ask a full administrator to import, or import now and add the connections later. |
| "The server stopped during the comparison." | The answers so far are kept. For the rest, start a new comparison and select **Only questions that were not compared yet**. |
