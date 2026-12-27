// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readDeck } from './readDeck';
import SlideDeck from './SlideDeck';

/**
 * The viewer's preview of a PowerPoint file: iHub Slides when the file holds
 * the slide plan iHub made it from, else the `fallback`, else a note that it can
 * only be downloaded.
 *
 * @param {Object} props
 * @param {Blob} props.blob - The file.
 * @param {boolean} [props.fill]
 * @param {import('react').ReactNode} [props.fallback] - Shown for a file without a slide plan.
 */
export default function SlidesPreview({ blob, fill = false, fallback = null }) {
  const { t } = useTranslation();
  const [state, setState] = useState({ status: 'loading' });

  useEffect(() => {
    let active = true;
    setState({ status: 'loading' });
    readDeck(blob)
      .then(deck => active && setState(deck ? { status: 'ready', deck } : { status: 'none' }))
      .catch(() => active && setState({ status: 'none' }));
    return () => {
      active = false;
    };
  }, [blob]);

  const padding = fill ? 'p-4' : '';
  if (state.status === 'loading') {
    return (
      <p className={`text-sm text-fg-muted ${padding}`}>
        {t('chatArtifacts.previewLoading', 'Loading preview…')}
      </p>
    );
  }
  if (state.status === 'none' && fallback) return fallback;
  if (state.status === 'none') {
    return (
      <p className={`text-sm text-fg-secondary ${padding}`}>
        {t(
          'slides.noPlan',
          'This presentation has no preview: it was not made from slides iHub wrote. Download it to open it.'
        )}
      </p>
    );
  }
  return <SlideDeck deck={state.deck} fill={fill} />;
}
