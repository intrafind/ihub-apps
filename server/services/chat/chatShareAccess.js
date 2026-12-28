// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * Share access — who may open a share link.
 *
 * The mirror of `chatAccess.authorizeChat`, for links instead of chats. A
 * share token is server-minted and unguessable, so unlike a chat id it *is* a
 * capability — but only in `public` mode. The other two modes bind it to a
 * sign-in, and a `users` share further to the people the owner named.
 *
 * Two answers besides "yes":
 *
 *  - **404** for a link that is missing, revoked, expired or used up, and for
 *    a signed-in caller who is not on a `users` share's list. One answer for
 *    all of them, so a dead link never confirms that it once worked.
 *  - **401** for an anonymous caller on a share that needs a sign-in. That is
 *    the one case the client can do something about — send the viewer to the
 *    login page and back to the link.
 *
 * The owner may always open their own link, in every mode — it is how they
 * check what they are about to send — and a member of the governance group may read it while they
 * have an open access to its owner, which leaves an audit entry when the link names other
 * people only. Neither of those opens counts as a view.
 *
 * @module services/chat/chatShareAccess
 */
import { isAnonymousUser, resolvePrincipal } from '../loop/runIdentity.js';
import { governanceAccessFor } from '../governance/governanceAccess.js';
import { auditAdminRead } from '../run/adminReadAudit.js';
import { isShareActive, isWithinArtifactGrace } from './chatSharing.js';

/**
 * Decide whether `user` may open `share`.
 *
 * @param {Object|null} share - Share document, or null when none was found.
 * @param {Object|undefined} user - `req.user`; undefined or `anonymous` for
 *   an anonymous caller.
 * @param {Object} [options]
 * @param {number} [options.now] - Clock, for tests.
 * @param {'transcript'|'artifact'} [options.purpose='transcript'] - What the
 *   caller is about to read. An artifact fetch is let through for a short
 *   while after the open that used a share's last view, because it is that
 *   viewer's page fetching the pictures the transcript it was just served
 *   names; see `SHARE_ARTIFACT_GRACE_MS`.
 * @returns {Promise<{ok: true, viewerId: string|null, counts: boolean, viaOwner: boolean,
 *   viaGovernance: boolean}|{ok: false, status: 401|404}>}
 *   `viewerId` is the signed-in caller's id (null for an anonymous viewer of a
 *   public share); `counts` says whether this open is a view the owner asked
 *   to have tracked — the owner's and a governance member's opens are not.
 */
export async function authorizeShareView(
  share,
  user,
  { now = Date.now(), purpose = 'transcript' } = {}
) {
  const open =
    isShareActive(share, now) || (purpose === 'artifact' && isWithinArtifactGrace(share, now));
  if (!open) return { ok: false, status: 404 };

  const anonymous = isAnonymousUser(user);
  const viewerId = anonymous ? null : String(user.id);

  if (!anonymous) {
    const me = await resolvePrincipal(user, { mode: share.identityMode || 'default' });
    if (me.id === share.ownerId) {
      return { ok: true, viewerId, counts: false, viaOwner: true, viaGovernance: false };
    }
    // Reading what was not shared with you takes an access of a member of Governance, not
    // admin rights. A delegated token (a personal API key, an add-in) never has it.
    const access = await governanceAccessFor(user, {
      ownerId: share.ownerId,
      chatId: share.chatId,
      at: share.createdAt
    });
    if (access) {
      if (share.mode === 'users' && !recipientsOf(share).includes(viewerId)) {
        await auditAdminRead({
          user,
          resource: 'chat',
          resourceId: share.chatId,
          accessId: access.id
        });
      }
      return { ok: true, viewerId, counts: false, viaOwner: false, viaGovernance: true };
    }
  }

  switch (share.mode) {
    case 'public':
      return { ok: true, viewerId, counts: true, viaOwner: false, viaGovernance: false };
    case 'authenticated':
      if (anonymous) return { ok: false, status: 401 };
      return { ok: true, viewerId, counts: true, viaOwner: false, viaGovernance: false };
    case 'users': {
      if (anonymous) return { ok: false, status: 401 };
      if (!recipientsOf(share).includes(viewerId)) return { ok: false, status: 404 };
      return { ok: true, viewerId, counts: true, viaOwner: false, viaGovernance: false };
    }
    default:
      return { ok: false, status: 404 };
  }
}

/** The people a `users` share names. */
function recipientsOf(share) {
  return Array.isArray(share.recipients) ? share.recipients : [];
}

export default authorizeShareView;
