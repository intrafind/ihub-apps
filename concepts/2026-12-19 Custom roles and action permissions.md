# Custom roles and action permissions

**Date:** 2026-12-19
**Issue:** [#4244](https://github.com/intrafind/ihub-apps/issues/4244)
**Status:** proposal, for review before any implementation

## What #4244 asks for, and what already exists

#4244 asks for two things. An urgent one: content admins must create, view, edit, run and manage
workflows. A larger one: administrators define their own roles, choose per role which features and
which actions (view, create, edit, run, delete) it gets, assign roles to users and groups, and see
an overview of what each role may do.

**The urgent part shipped.** PR #4340 (5.7 in #4342, 5.8 in #4341) lets content admins manage
skills, workflows and marketplace content, limited to the items their groups grant. Running a
workflow follows the `workflows` list of the user's groups, which the `users` group gets as `["*"]`
by default (decision of 2026-12-19 on #3739).

**Groups already are custom roles.** An admin creates a group in **Admin → Groups**, names and
describes it, maps it to IdP groups (`mappings`), lets it inherit from other groups (`inherits`),
and sets its permissions. So "create a role" and "assign a role to users and groups" exist today.
What is missing is finer than that:

| #4244 asks for | Today | Gap |
| --- | --- | --- |
| Create, name, describe, edit, delete roles | Groups | none |
| Assign roles to users and groups | Group mappings, user's groups, inheritance | none |
| Choose which features a role gets | Lists per content type, booleans per feature, `contentAdmin`, `adminAccess` | the admin area is all or nothing, apart from content |
| Separate view / create / edit / run / delete | One boolean per area: a content admin may do every action on the items they manage | **no actions** |
| Overview of a role's permissions | The group editor shows the fields | no summary, no "what can this person do" |
| Users see what they may do | The UI hides what they may not | no explanation |
| Same rules in UI and API | Server checks `adminAuth` / `contentAdminAuth`, client mirrors them | holds; must hold for anything new |

## Proposal

### 1. Admin areas as a permission

**A group can grant single admin areas without full admin.** Today `adminAccess` opens every admin
page; `contentAdmin` opens the content pages. A new list, `permissions.adminAreas`, names the areas a
group may use:

```json
"permissions": {
  "adminAreas": ["usage", "feedback", "runs", "auditLog"]
}
```

The areas are the sections and pages of the admin menu, a closed list kept in one shared file
(`shared/adminAreas.js`), for example `usage`, `feedback`, `runs`, `auditLog`, `chatHistory`,
`logging`, `telemetry`, `systemResources`, `scheduledTasks`, `groups`, `users`, `models`,
`integrations`. `adminAccess: true` keeps meaning "every area". `contentAdmin: true` keeps meaning
the content areas, so nothing changes for existing groups.

The server checks it with one middleware, `adminAreaAuth('usage')`, which replaces `adminAuth` on
the routes of that area. Routes that change who may do what (groups, users, OAuth clients, platform
settings, secrets) stay behind full admin in the first step: an area admin who can edit groups could
grant themselves everything.

This covers the "monitoring and reporting role" of the issue without touching content.

### 2. Actions per content type

**A group can grant actions on a content type, not only the whole type.** For apps, prompts,
skills and workflows, a group gets a list of actions:

```json
"permissions": {
  "contentActions": {
    "workflows": ["view", "create", "edit", "run", "delete", "publish"],
    "apps": ["view", "edit"]
  }
}
```

- `view`: see the item in the admin list and open it read-only.
- `create`: create, import, clone or install from the marketplace; the new item is granted to the
  creator's groups as today (`services/contentAdminGrant.js`).
- `edit`: change and enable or disable.
- `delete`: delete or uninstall.
- `publish` (workflows): publish a new version.
- `run`: start a workflow from the admin pages or a test chat for an app. Running for end users
  stays governed by the `workflows` and `apps` lists.

`contentAdmin: true` stays and means every action on every content type, within the items the
group grants. A group without `contentActions` behaves as today.

Each content route checks its action through one helper, `mayDo(user, type, action, itemId)`, built
on `utils/contentAdminScope.js`. The client gets the resolved actions in `/api/auth/status`
(`permissions.contentActions`) and hides buttons the user may not use; the server stays the check.

### 3. Overview and explanation

- **Group editor:** a "What members can do" panel that lists, in words, the areas and actions the
  group gives, including what it inherits, and marks where they come from.
- **Users:** **Admin → Users → a user** shows the same summary for the user's groups together.
- **Members:** a page or menu entry for a signed-in user that lists what they may do in the admin
  area. Hidden buttons stay hidden; the page answers "why can I not see X".

### 4. Role templates

**Ready-made roles make the feature usable without reading this page.** The defaults gain groups
that are disabled until an admin turns them on (no members, no mappings): "Content editor"
(content actions without delete), "Workflow developer" (all workflow actions), "Monitoring"
(usage, feedback, runs, audit log). They come through a migration and `server/defaults/`.

## Rules that hold throughout

- **The server decides.** Every new permission is checked in a route middleware or service; the
  client only renders what `/api/auth/status` says.
- **No one grants more than they have.** Only full admins edit groups, users and platform settings
  in this design. Delegated group editing is a later step with its own rule ("only areas and
  actions you have yourself").
- **Machine principals stay out.** API keys, OAuth clients and agents never get admin areas or
  content actions, as `contentAdminAuth` already ensures for content.
- **Audit.** A change to `adminAreas` or `contentActions` of a group is an audit entry, like other
  group changes. A refused area or action is counted, without user or item labels.
- **No break.** Existing groups keep their meaning; a migration only adds the template groups.

## Phases

1. **Admin areas** (section 1), with the group editor field and the summary panel. Smallest change,
   answers the monitoring role.
2. **Content actions** (section 2) for workflows first, then apps, prompts and skills.
3. **Overview for users and role templates** (sections 3 and 4).

Each phase is one PR with a walkthrough of the group editor and of an area admin's menu.

## Open decisions

1. **Areas list:** which admin pages are areas of their own, and which are grouped (for example
   one `observability` area instead of six pages).
2. **Area admins and secrets:** may an `integrations` or `models` area admin see and change API
   keys, or only enable and disable? Recommendation: not in phase 1; keep both behind full admin.
3. **`run` for content admins:** should "run from the admin page" need `run` explicitly, or follow
   the user's normal `workflows` access? Recommendation: follow normal access, and drop `run` from
   the action list unless a customer needs it.
4. **Template groups:** ship them disabled, or only document them? Recommendation: ship disabled.
5. **Scope:** does #4244 count as done after phase 1 and the urgent part, with phases 2 and 3 as
   follow-up issues?
