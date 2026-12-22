// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getAdminApiErrorMessage, makeAdminApiCall } from '../../../api/adminApi';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AdminLoadGate from '../components/AdminLoadGate';
import ModelsTabsHeader from '../components/ModelsTabsHeader';
import { useAuth } from '../../../shared/contexts/AuthContext';
import { isFullAdmin } from '../utils/adminAccess';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import {
  INPUT_CLASS,
  LABEL_CLASS,
  PRIMARY_BUTTON_CLASS,
  SECONDARY_BUTTON_CLASS
} from '../components/formStyles';
import { textSegments } from '../utils/routingReviewText';
import { saveItemOriginal } from '../../projects/utils/itemOriginal';

/** The original of a file the shared copy names, as a Blob. */
async function fetchReviewFile(reviewId, fileId) {
  const response = await makeAdminApiCall(
    `/admin/routing-reviews/${encodeURIComponent(reviewId)}/files/${encodeURIComponent(fileId)}`,
    { responseType: 'blob' }
  );
  return {
    blob: response.data,
    contentDisposition: response.headers?.['content-disposition'] || null
  };
}

const CARD = 'rounded-lg border border-border bg-surface p-5 shadow-xs';
const REJECT_REASONS = ['really_sensitive', 'use_approved_model', 'needs_more_context', 'other'];
const STATUS_CLASS = {
  open: 'bg-warning-subtle text-fg',
  approved: 'bg-success-subtle text-fg',
  rejected: 'bg-danger-subtle text-fg',
  withdrawn: 'bg-surface-muted text-fg-muted'
};

function formatTime(value, language) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
}

function StatusBadge({ status }) {
  const { t } = useTranslation();
  const labels = {
    open: t('admin.routingReviews.status.open', 'Open'),
    approved: t('admin.routingReviews.status.approved', 'Approved'),
    rejected: t('admin.routingReviews.status.rejected', 'Rejected'),
    withdrawn: t('admin.routingReviews.status.withdrawn', 'Withdrawn')
  };
  return (
    <span
      className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[status] || ''}`}
    >
      {labels[status] || status}
    </span>
  );
}

/** A text with the places the detectors found marked. */
function MarkedText({ text, ranges, kindLabel }) {
  return (
    <p className="whitespace-pre-wrap break-words text-sm text-fg">
      {textSegments(text, ranges).map((segment, index) =>
        segment.kind ? (
          <mark
            key={index}
            className="rounded-sm bg-warning-subtle px-0.5 text-fg ring-1 ring-warning/40"
            title={kindLabel(segment.kind)}
          >
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        )
      )}
    </p>
  );
}

/** The list of requests, open ones first. */
function ReviewList({ items, language, onOpen }) {
  const { t } = useTranslation();
  if (items.length === 0) {
    return (
      <div className={CARD} data-testid="routing-reviews-empty">
        <p className="text-sm text-fg-muted">
          {t(
            'admin.routingReviews.empty',
            'No approval requests yet. When people are blocked from using a model in enforce mode, they can ask you here.'
          )}
        </p>
      </div>
    );
  }
  return (
    <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
      {items.map(item => (
        <li key={item.id}>
          <button
            type="button"
            onClick={() => onOpen(item.id)}
            className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface-muted focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary"
            data-testid="routing-review-row"
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-fg">
                {t('admin.routingReviews.rowTitle', {
                  person: item.requester?.name || item.requester?.id,
                  model: item.modelName,
                  defaultValue: '{{person}} asks for {{model}}'
                })}
              </span>
              <span className="block truncate text-xs text-fg-muted">
                {formatTime(item.createdAt, language)}
                {item.reason ? ` · ${item.reason}` : ''}
              </span>
            </span>
            <StatusBadge status={item.status} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** One request: what the person shared, and the decision. */
function ReviewDetail({ review, language, levelName, kindLabel, onDecided, onBack }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [note, setNote] = useState('');
  const [rejectReason, setRejectReason] = useState('really_sensitive');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Downloads in flight, by file id: each clears only its own.
  const [fileBusy, setFileBusy] = useState(() => new Set());
  const [fileError, setFileError] = useState(null);
  const open = review.status === 'open';

  const downloadFile = async file => {
    setFileBusy(pending => new Set(pending).add(file.fileId));
    setFileError(null);
    try {
      await saveItemOriginal(fetchReviewFile, review.id, { id: file.fileId, name: file.name });
    } catch (err) {
      const message =
        err?.code === 'DOWNLOAD_NOT_SAVED'
          ? t(
              'projects.errors.downloadNotSaved',
              'The file arrived, but the browser did not save it. Please try again.'
            )
          : getAdminApiErrorMessage(err);
      setFileError({ fileId: file.fileId, message });
      announce(message);
    } finally {
      setFileBusy(pending => {
        const next = new Set(pending);
        next.delete(file.fileId);
        return next;
      });
    }
  };
  const findings = review.findings || [];

  const decide = async action => {
    setBusy(true);
    setError(null);
    try {
      const response = await makeAdminApiCall(
        `/admin/routing-reviews/${encodeURIComponent(review.id)}/_${action}`,
        {
          method: 'POST',
          body: { note: note.trim() || undefined, ...(action === 'reject' ? { rejectReason } : {}) }
        }
      );
      announce(
        action === 'approve'
          ? t('admin.routingReviews.approved', 'Approved. The person can send the message again.')
          : t('admin.routingReviews.rejected', 'Rejected. The person sees your reason.')
      );
      onDecided(response.data);
    } catch (err) {
      const message = getAdminApiErrorMessage(err);
      setError(message);
      announce(message);
    } finally {
      setBusy(false);
    }
  };

  const reasonLabels = {
    really_sensitive: t(
      'admin.routingReviews.rejectReasons.really_sensitive',
      'The content really is that sensitive'
    ),
    use_approved_model: t(
      'admin.routingReviews.rejectReasons.use_approved_model',
      'An approved model can do this'
    ),
    needs_more_context: t(
      'admin.routingReviews.rejectReasons.needs_more_context',
      'More context is needed'
    ),
    other: t('admin.routingReviews.rejectReasons.other', 'Another reason (see note)')
  };
  const becauseText = review.kinds?.length
    ? t('admin.routingReviews.becauseKinds', {
        kinds: review.kinds.map(kindLabel).join(', '),
        defaultValue: 'Found: {{kinds}}'
      })
    : null;

  return (
    <div className="space-y-6" data-testid="routing-review-detail">
      <button type="button" onClick={onBack} className={SECONDARY_BUTTON_CLASS}>
        {t('admin.routingReviews.back', 'All requests')}
      </button>
      <section className={CARD} aria-label={t('admin.routingReviews.request', 'Request')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-fg">
              {t('admin.routingReviews.rowTitle', {
                person: review.requester?.name || review.requester?.id,
                model: review.modelName,
                defaultValue: '{{person}} asks for {{model}}'
              })}
            </h2>
            <p className="mt-1 text-sm text-fg-muted">
              {t('admin.routingReviews.levelLine', {
                level: levelName(review.level),
                time: formatTime(review.createdAt, language),
                defaultValue: 'Chat classified as {{level}} · asked {{time}}'
              })}
              {becauseText ? ` · ${becauseText}` : ''}
            </p>
          </div>
          <StatusBadge status={review.status} />
        </div>
        {review.reason && (
          <div className="mt-4">
            <p className={LABEL_CLASS}>{t('admin.routingReviews.reason', 'Their reason')}</p>
            <p className="whitespace-pre-wrap text-sm text-fg">{review.reason}</p>
          </div>
        )}
        {!open && (
          <p className="mt-4 text-sm text-fg-muted" data-testid="routing-review-outcome">
            {review.status === 'approved'
              ? t('admin.routingReviews.approvedBy', {
                  name: review.decidedBy?.name,
                  until: formatTime(review.approvedUntil, language),
                  defaultValue: 'Approved by {{name}}, valid until {{until}}.'
                })
              : review.status === 'rejected'
                ? t('admin.routingReviews.rejectedBy', {
                    name: review.decidedBy?.name,
                    reason: reasonLabels[review.rejectReason] || review.rejectReason,
                    defaultValue: 'Rejected by {{name}}: {{reason}}.'
                  })
                : t('admin.routingReviews.withdrawnText', 'The person withdrew the request.')}
            {review.note ? ` ${review.note}` : ''}
          </p>
        )}
      </section>

      <section className={CARD} aria-label={t('admin.routingReviews.chat', 'Shared chat')}>
        <h2 className="text-base font-semibold text-fg">
          {t('admin.routingReviews.chat', 'Shared chat')}
        </h2>
        {review.content ? (
          <>
            <p className="mt-1 text-xs text-fg-muted">
              {t(
                'admin.routingReviews.viewLogged',
                'The person shared this chat for your decision. Your view is recorded in the audit log.'
              )}
            </p>
            <ol className="mt-4 space-y-4" data-testid="routing-review-transcript">
              {review.content.messages.map((message, index) => (
                <li
                  key={index}
                  className={`rounded-md border border-border p-3 ${
                    message.role === 'user' ? 'bg-surface-muted' : 'bg-surface'
                  }`}
                >
                  <p className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-muted">
                    {message.role === 'user'
                      ? t('admin.routingReviews.person', 'Person')
                      : t('admin.routingReviews.assistant', 'Answer')}
                  </p>
                  <MarkedText
                    text={message.content}
                    ranges={findings[index]?.content}
                    kindLabel={kindLabel}
                  />
                  {(message.files || []).map((file, fileIndex) => (
                    <details key={fileIndex} className="mt-2 rounded-md border border-border">
                      <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-fg">
                        {t('admin.routingReviews.file', {
                          name: file.name,
                          count: findings[index]?.files?.[fileIndex]?.length || 0,
                          defaultValue: 'File: {{name}} ({{count}} found)'
                        })}
                      </summary>
                      {file.fileId && (
                        <div className="flex flex-wrap items-center gap-3 border-t border-border px-3 py-2">
                          <button
                            type="button"
                            className="text-sm font-medium text-link hover:underline disabled:opacity-60"
                            onClick={() => downloadFile(file)}
                            disabled={fileBusy.has(file.fileId)}
                            data-testid="routing-review-file-download"
                          >
                            {t('admin.routingReviews.downloadOriginal', 'Download original')}
                          </button>
                          <span className="text-xs text-fg-muted">
                            {t(
                              'admin.routingReviews.downloadLogged',
                              'The download is recorded in the audit log.'
                            )}
                          </span>
                          {fileError?.fileId === file.fileId && (
                            <span className="text-sm text-danger">{fileError.message}</span>
                          )}
                        </div>
                      )}
                      <div className="max-h-96 overflow-auto border-t border-border px-3 py-2">
                        <MarkedText
                          text={file.text}
                          ranges={findings[index]?.files?.[fileIndex]}
                          kindLabel={kindLabel}
                        />
                      </div>
                    </details>
                  ))}
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="mt-2 text-sm text-fg-muted">
            {t(
              'admin.routingReviews.contentDeleted',
              'The shared chat was deleted: after the retention time, on withdrawal, or because the chat was deleted.'
            )}
          </p>
        )}
      </section>

      {open && (
        <section className={CARD} aria-label={t('admin.routingReviews.decision', 'Decision')}>
          <h2 className="text-base font-semibold text-fg">
            {t('admin.routingReviews.decision', 'Decision')}
          </h2>
          {review.ownRequest ? (
            <p className="mt-2 text-sm text-fg-muted" data-testid="routing-review-own">
              {t(
                'admin.routingReviews.ownRequest',
                'This is your own request. Another administrator must decide it.'
              )}
            </p>
          ) : (
            <div className="mt-4 space-y-4">
              <p className="text-sm text-fg-muted">
                {t(
                  'admin.routingReviews.approveHint',
                  'Approving lets this chat use the model up to this level for a few days. Nothing else changes.'
                )}
              </p>
              <div>
                <label htmlFor="routing-review-note" className={LABEL_CLASS}>
                  {t('admin.routingReviews.note', 'Note to the person (optional)')}
                </label>
                <textarea
                  id="routing-review-note"
                  className={INPUT_CLASS}
                  rows={2}
                  maxLength={500}
                  value={note}
                  onChange={event => setNote(event.target.value)}
                />
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <button
                  type="button"
                  className={PRIMARY_BUTTON_CLASS}
                  disabled={busy}
                  onClick={() => decide('approve')}
                  data-testid="routing-review-approve"
                >
                  {t('admin.routingReviews.approve', 'Approve for this chat')}
                </button>
                <div>
                  <label htmlFor="routing-review-reject-reason" className={LABEL_CLASS}>
                    {t('admin.routingReviews.rejectReason', 'Reason for rejecting')}
                  </label>
                  <select
                    id="routing-review-reject-reason"
                    className={INPUT_CLASS}
                    value={rejectReason}
                    onChange={event => setRejectReason(event.target.value)}
                  >
                    {REJECT_REASONS.map(reason => (
                      <option key={reason} value={reason}>
                        {reasonLabels[reason]}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  className={SECONDARY_BUTTON_CLASS}
                  disabled={busy}
                  onClick={() => decide('reject')}
                  data-testid="routing-review-reject"
                >
                  {t('admin.routingReviews.reject', 'Reject')}
                </button>
              </div>
              {error && <p className="text-sm text-danger">{error}</p>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * Admin → Models → Approval requests: people blocked by automatic model
 * routing ask for a model to be approved for one chat (#2900). The list, and
 * one request with the chat the person shared, where the detectors found
 * something, and Approve or Reject.
 */
function AdminRoutingReviewsPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  // The Models tabs lead to pages only full admins may open.
  const fullAdmin = isFullAdmin(user);
  const navigate = useNavigate();
  const { reviewId } = useParams();
  const language = i18n.language || 'en';
  const [items, setItems] = useState([]);
  const [openCount, setOpenCount] = useState(0);
  const [levels, setLevels] = useState([]);
  // The open request, keyed by its id so a change of the URL shows no stale one.
  const [detail, setDetail] = useState(null);
  const announce = useAnnounce();

  const load = useAdminConfigLoad({
    sources: {
      reviews: {
        load: async () => (await makeAdminApiCall('/admin/routing-reviews')).data,
        onLoad: data => {
          setItems(Array.isArray(data?.items) ? data.items : []);
          setOpenCount(data?.openCount || 0);
          // The levels' names come with the list: a reviewer cannot read the routing settings.
          if (data?.levelNames && typeof data.levelNames === 'object') {
            setLevels(Object.entries(data.levelNames).map(([id, name]) => ({ id, name })));
          }
        }
      }
    }
  });

  useEffect(() => {
    if (!reviewId) return undefined;
    let cancelled = false;
    makeAdminApiCall(`/admin/routing-reviews/${encodeURIComponent(reviewId)}`)
      .then(response => {
        if (!cancelled) setDetail({ id: reviewId, review: response.data, error: null });
      })
      .catch(err => {
        if (cancelled) return;
        const message = getAdminApiErrorMessage(err);
        setDetail({ id: reviewId, review: null, error: message });
        announce(message);
      });
    return () => {
      cancelled = true;
    };
  }, [reviewId, announce]);
  const current = reviewId && detail?.id === reviewId ? detail : null;
  const review = current?.review ?? null;
  const detailError = current?.error ?? null;

  const levelName = useCallback(
    id => {
      const level = levels.find(entry => entry.id === id);
      const name = level?.name;
      if (!name) return id;
      return typeof name === 'string' ? name : name[language.split('-')[0]] || name.en || id;
    },
    [levels, language]
  );
  const kindLabel = useCallback(kind => t(`guardrails.kinds.${kind}`, kind), [t]);

  const onDecided = next => {
    setDetail(current =>
      current ? { ...current, review: { ...current.review, ...next } } : current
    );
    setItems(current => current.map(item => (item.id === next.id ? { ...item, ...next } : item)));
    setOpenCount(count => Math.max(0, count - 1));
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:px-8">
      {!fullAdmin ? (
        <div className="mb-6">
          <h1 className="text-2xl font-semibold text-fg">
            {t('admin.routingReviews.title', 'Approval requests')}
          </h1>
        </div>
      ) : (
        <ModelsTabsHeader reviewCount={openCount} />
      )}
      {load.status !== 'ready' ? (
        <AdminLoadGate
          load={load}
          resourceLabel={t('admin.routingReviews.title', 'Approval requests')}
        >
          {() => null}
        </AdminLoadGate>
      ) : (
        <div data-testid="routing-reviews-page">
          {reviewId ? (
            review ? (
              <ReviewDetail
                review={review}
                language={language}
                levelName={levelName}
                kindLabel={kindLabel}
                onDecided={onDecided}
                onBack={() => navigate('/admin/routing-reviews')}
              />
            ) : detailError ? (
              <p className="text-sm text-danger">{detailError}</p>
            ) : (
              <p className="text-sm text-fg-muted">{t('common.loading', 'Loading...')}</p>
            )
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-fg-muted">
                {t(
                  'admin.routingReviews.intro',
                  'People ask here when a model they need is not approved for how sensitive their chat is. Read what they shared, then approve the model for that chat or reject with a reason.'
                )}
              </p>
              <ReviewList
                items={items}
                language={language}
                onOpen={id => navigate(`/admin/routing-reviews/${encodeURIComponent(id)}`)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default AdminRoutingReviewsPage;
