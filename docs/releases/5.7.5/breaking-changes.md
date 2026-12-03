# Breaking Changes — 5.7.5

## Access: anonymous visitors use only the default model

**For:** admins · **Action:** required after upgrading, only if anonymous visitors need another model

**Affects you if:** anonymous visitors should use a model that is not the default model. Check the
model list of the group **Anonymous** under **Admin → Groups**.

The group **Anonymous** used to name its models (`gemini-flash-latest` and `local-vllm`). Every
signed-in user inherits **Anonymous**, so everyone got those models. You could not limit them to a
smaller group, such as HR. **Anonymous** now grants the Chat app and the default model.

- A group's model list can hold **Default model (whichever is set as default)** (`"@default"`).
  It follows the default when you make another model the default.
- The update changes the list to `["@default"]` only if it is still a shipped list. A list you
  changed stays as it is, and the server log says so.
- Signed-in users keep their models through their other groups.

**What to do:** after the update, add each model anonymous visitors need to the model list of
**Anonymous** under **Admin → Groups** (**Admin → Gruppen**).

**If you do nothing:** anonymous visitors can use only the default model.
**Learn more:** [Access control → The default model as a grant](../../access-control.md#the-default-model-as-a-grant)

## Models: an invalid AWS region stops the model call

**For:** admins · **Action:** required after upgrading, only if a Bedrock model has an invalid region

**Affects you if:** an AWS Bedrock model or provider sets a region that does not exist, for example
`us-east1` instead of `us-east-1`.

Before, iHub sent the data to another region. Now the model call stops with a message that names
the wrong region, so your data stays where you configured it. Saving a model with such a region is
refused.

**What to do:** correct the region under **Admin → Models → Providers** or in the model. Without a
region, the server's `AWS_REGION` applies (default `eu-central-1`).

**If you do nothing:** chats with that model fail with an error that names the region.
**Learn more:** [Models → AWS Bedrock region configuration](../../models.md#region-configuration)

## Prompts: the App Generator prompt is removed

**For:** admins · developers · **Action:** required before upgrading, only if you changed the App Generator prompt

**Affects you if:** you changed the prompt **App Generator** (`app-generator`), or a script calls
`GET /api/admin/prompts/app-generator`.

The prompt prepared drafts for the old app wizard. **New app** drafts apps with iHub's own
instructions, so the prompt no longer did anything, yet every user saw it in the prompt library.

**What to do:**

1. To keep your text, copy `contents/prompts/app-generator.json` out of `contents/` before you
   upgrade.
2. Stop calling `GET /api/admin/prompts/app-generator`. There is no replacement.

**If you do nothing:** the update deletes `contents/prompts/app-generator.json`, including a changed
copy. A prompt with this ID under another file name stays. New installations no longer ship it.

**Also removed:** `GET /api/admin/prompts/app-generator` (now 404), and the field `brief` in the
responses from `POST /api/admin/apps/_generate` and `POST /api/apps/_generate`.
**Learn more:** [Build your first app](../../app-quickstart.md#create-the-app-by-describing-it)
