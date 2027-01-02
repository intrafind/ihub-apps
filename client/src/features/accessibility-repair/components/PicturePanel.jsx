// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_ALT_LENGTH } from '../../../../../shared/pdfAccessibility/repair.js';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import AnnouncedError from '../../../shared/components/AnnouncedError';
import Badge from '../../../shared/components/Badge';
import Button from '../../../shared/components/Button';
import Icon from '../../../shared/components/Icon';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { useNotedDraft } from '../hooks/useNotedDraft';
import { placeInViewport } from '../utils/pageBox';

const CROP = { width: 320, height: 200 };

/** Draws only the place of the picture, sharp enough to see what it shows. */
async function drawCrop(document, { page: number, box }, canvas, signal) {
  const page = await document.getPage(number);
  const place = placeInViewport(page.getViewport({ scale: 1 }), box);
  const width = Math.max(1, place.width);
  const height = Math.max(1, place.height);
  const shown = Math.min(CROP.width / width, CROP.height / height, 2);
  const scale = shown * (window.devicePixelRatio || 1);
  const viewport = page.getViewport({
    scale,
    offsetX: -place.left * scale,
    offsetY: -place.top * scale
  });
  if (signal.aborted) return;
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  canvas.style.width = `${width * shown}px`;
  const task = page.render({ canvas, viewport });
  signal.addEventListener('abort', () => task.cancel(), { once: true });
  await task.promise;
}

function Crop({ document, picture }) {
  const canvasRef = useRef(null);
  const { page, box } = picture;
  const place = box?.join();
  useEffect(() => {
    if (!document || !place) return undefined;
    const abort = new AbortController();
    drawCrop(document, { page, box: place.split(',').map(Number) }, canvasRef.current, abort.signal)
      // The page beside shows it too.
      .catch(() => {});
    return () => abort.abort();
  }, [document, page, place]);
  // The field below it says in words what it shows.
  return <canvas ref={canvasRef} aria-hidden="true" className="max-w-full rounded-xs bg-white" />;
}

/** One picture: what it says to somebody who does not see it. */
function PictureForm({ number, picture, language, document, onSave, onDraft }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const id = useId();
  const altRef = useRef(null);
  const [draft, setDraft] = useState({ alt: picture.alt, isDecorative: picture.isDecorative });
  const [state, setState] = useState({});
  const isChanged =
    draft.isDecorative !== picture.isDecorative ||
    (!draft.isDecorative && draft.alt.trim() !== picture.alt.trim());
  useNotedDraft(onDraft, `picture ${picture.id}`, isChanged);

  const save = async event => {
    event.preventDefault();
    if (!draft.isDecorative && !draft.alt.trim()) {
      setState({ error: t('accessibilityRepair.pictures.missing') });
      altRef.current.focus();
      return;
    }
    setState({ busy: true });
    try {
      await onSave(
        draft.isDecorative
          ? { id: picture.id, isDecorative: true }
          : { id: picture.id, alt: draft.alt.trim() }
      );
      setState({});
      announce(t('accessibilityRepair.saved'));
    } catch (error) {
      setState({ error: apiErrorMessage(error, t, t('accessibilityRepair.failed')) });
    }
  };

  return (
    <li className="rounded-control border border-line px-4 py-3" data-testid="repair-picture">
      <form onSubmit={save} aria-labelledby={`${id}-name`}>
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={`${id}-name`} className="text-sm font-semibold text-fg">
            {t('accessibilityRepair.pictures.onPage', { number })}
          </h3>
          {picture.isOpen && (
            <Badge tone="warning" icon={<Icon name="exclamation-triangle" size="xs" />}>
              {t('accessibilityRepair.pictures.open')}
            </Badge>
          )}
          {picture.by && !picture.isDecorative && (
            <Badge>{t(`accessibilityRepair.pictures.by.${picture.by}`)}</Badge>
          )}
        </div>
        <div className="mt-2">
          <Crop document={document} picture={picture} />
        </div>
        <label htmlFor={`${id}-alt`} className="mt-3 block text-sm font-medium text-fg">
          {t('accessibilityRepair.pictures.alt')}
        </label>
        <textarea
          ref={altRef}
          id={`${id}-alt`}
          rows={3}
          lang={language}
          maxLength={MAX_ALT_LENGTH}
          value={draft.alt}
          disabled={draft.isDecorative}
          onChange={event => setDraft({ ...draft, alt: event.target.value })}
          aria-invalid={Boolean(state.error)}
          aria-describedby={`${id}-help`}
          className="mt-1 w-full rounded-control border border-line-control bg-surface px-3 py-2 text-sm text-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-50"
        />
        <div id={`${id}-help`} className="text-sm">
          <p className="text-fg-muted">{t('accessibilityRepair.pictures.hint')}</p>
          {state.error && <AnnouncedError message={state.error} />}
        </div>
        <label className="mt-2 flex items-start gap-2 text-sm text-fg">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={draft.isDecorative}
            onChange={event => setDraft({ ...draft, isDecorative: event.target.checked })}
          />
          {t('accessibilityRepair.pictures.decorative')}
        </label>
        <Button
          type="submit"
          size="sm"
          className="mt-3"
          variant={picture.isOpen || isChanged ? 'primary' : 'secondary'}
          loading={state.busy}
          aria-describedby={`${id}-name`}
        >
          {t(
            `accessibilityRepair.pictures.${picture.isOpen && !isChanged && picture.alt ? 'confirm' : 'save'}`
          )}
        </Button>
      </form>
    </li>
  );
}

/** The pictures of a page with their descriptions, to correct and to fill in. */
function PicturePanel({ pictures, ...rest }) {
  return (
    <ul className="space-y-3">
      {pictures.map(({ number, ...picture }) => (
        <PictureForm key={picture.id} number={number} picture={picture} {...rest} />
      ))}
    </ul>
  );
}

export default PicturePanel;
