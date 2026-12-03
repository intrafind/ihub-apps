# Breaking Changes — 5.7.2

## Skills: earlier versions are visible only to owners and editors

**For:** users · **Action:** none — behaviour changes

**Affects you if:** you share personal skills with people who may only use them.

Before, anyone a personal skill was shared with could read all its earlier versions. That
included text the owner had removed before sharing.

Now only the owner and people who may edit the skill see its history, as for prompts. Everyone
else can still use the current version.

**If you do nothing:** people who may only use a shared skill no longer see its earlier versions.

## Chat: images from other sites show as links

**For:** admins · **Action:** none — behaviour changes, only if an app shows images from another site

**Affects you if:** an app's prompt makes the model embed images from an external service, such
as a chart or image URL.

To close a security hole, iHub no longer loads content from other sites into answers. See
[Chat: answers can no longer send chat content to other sites](#chat-answers-can-no-longer-send-chat-content-to-other-sites).

- An image from another site shows as a link with its alt text and host.
- Videos, frames, background images and styles in answers are removed.
- Mermaid diagrams that would load an image or stylesheet from another site show their source.
- The same applies to artifact and file previews, the canvas, chat exports and the Outlook
  add-in.

Content that admins write keeps external images and styles: pages, usage guides and app texts.

**If you do nothing:** users of such an app see links instead of the images. There is no setting
to restore the old behaviour.
**Learn more:** [Security → Rendering model output](../../security.md#rendering-model-output)

## Tool approval: the page reader counts as an external tool

**For:** admins · **Action:** none — behaviour changes, only if you set tool approval defaults

**Affects you if:** you set approval defaults under **Admin → Security → Tool approval**, or an
app sets one for the page reader.

A page address can carry chat data to any host, so the page reader (`read_url`) is now an
external tool. It is also marked as a tool that only reads.

- With the external default set to `always`, iHub now asks before every page read. Before, the
  approval card called the page reader "Internal" and did not ask.
- With `writes` as the default, iHub no longer asks for page reads. This also applies to an app
  that sets `writes` for `read_url`.

**If you do nothing:** users see approval requests for page reads where the external default is
`always`, and none where it is `writes`. Without approval defaults, nothing changes.
**Learn more:** [Tool approval → Side effect and data flow](../../tool-approval.md#side-effect-and-data-flow)
