// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AtSymbolIcon,
  BanknotesIcon,
  BuildingOffice2Icon,
  MapPinIcon,
  PhoneIcon,
  QuestionMarkCircleIcon,
  TruckIcon,
  UserIcon
} from '@heroicons/react/24/outline';
import { shortName } from '../logic';
import { BOX, layoutLinks } from '../linkLayout';
import { EmptyText, FIELD_CLASS, FOCUS_RING, SourceMarkers } from './parts';

const ICONS = {
  person: UserIcon,
  company: BuildingOffice2Icon,
  phone: PhoneIcon,
  email: AtSymbolIcon,
  account: BanknotesIcon,
  vehicle: TruckIcon,
  address: MapPinIcon
};

/** Who and what the file connects, as a picture and as a list with the same content. */
function LinksView({ result, docById, focus, showSources }) {
  const { t } = useTranslation();
  const graph = useMemo(() => layoutLinks(result?.entities, result?.links), [result]);
  const [picked, setPicked] = useState('');
  if (!graph.edges.length)
    return <EmptyText>{t('investigation.links.empty', 'The file states no links.')}</EmptyText>;

  const names = new Map(graph.nodes.map(n => [n.id, n.value]));
  const type = value => t(`investigation.entityTypes.${value}`, value);
  const touches = edge => !picked || edge.from === picked || edge.to === picked;
  const shown = graph.edges.filter(touches);
  const near = new Set(shown.flatMap(e => [e.from, e.to]));
  const selected = graph.edges.find(e => e.id === focus?.key);
  const pickNode = id => setPicked(p => (p === id ? '' : id));

  return (
    <div className="py-4">
      <div className="px-4">
        <select
          value={picked}
          onChange={e => setPicked(e.target.value)}
          aria-label={t('investigation.links.filter', 'Show links of')}
          className={`${FIELD_CLASS} max-w-full`}
        >
          <option value="">{t('investigation.links.all', 'All links')}</option>
          {[...graph.nodes]
            .sort((a, b) => a.value.localeCompare(b.value))
            .map(n => (
              <option key={n.id} value={n.id}>
                {n.value} ({type(n.type)})
              </option>
            ))}
        </select>
      </div>
      {/* The list below holds the same links for keyboard and screen readers. */}
      <div
        className="overflow-x-auto px-2 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
        role="region"
        aria-label={t(
          'investigation.links.picture',
          'Picture of the links; the list below holds the same'
        )}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
        tabIndex={0}
      >
        <svg
          viewBox={`0 0 ${graph.width} ${graph.height}`}
          style={{ minWidth: Math.min(graph.width, 640) * 0.9, maxWidth: graph.width * 1.15 }}
          className="mx-auto block w-full select-none"
          aria-hidden="true"
        >
          {graph.columns.map(c => (
            <text key={c.x} x={c.x} y={20} className="fill-fg-muted text-[11px]">
              {t(`investigation.links.columns.${c.kind}`, c.kind)}
            </text>
          ))}
          {graph.edges.map(e => {
            const on = e.id === selected?.id;
            return (
              <g
                key={e.id}
                onClick={() => showSources(e.id, e.sources)}
                className="group cursor-pointer"
              >
                <title>{`${names.get(e.from)} – ${names.get(e.to)}: ${e.relation}`}</title>
                <path
                  d={e.path}
                  fill="none"
                  strokeWidth={on ? 2.5 : 1.25}
                  className={
                    on
                      ? 'stroke-primary-fg'
                      : `stroke-line-control group-hover:stroke-primary-fg ${touches(e) ? '' : 'opacity-20'}`
                  }
                />
                <path d={e.path} fill="none" stroke="transparent" strokeWidth={12} />
              </g>
            );
          })}
          {graph.nodes.map(n => {
            const Icon = ICONS[n.type] || QuestionMarkCircleIcon;
            return (
              <g
                key={n.id}
                transform={`translate(${n.x},${n.y})`}
                onClick={() => pickNode(n.id)}
                className={`cursor-pointer ${near.has(n.id) ? '' : 'opacity-30'}`}
              >
                <title>{`${type(n.type)}: ${n.value}`}</title>
                <rect
                  width={BOX.width}
                  height={BOX.height}
                  rx={6}
                  className={
                    picked === n.id
                      ? 'fill-primary-subtle stroke-primary-fg'
                      : 'fill-surface stroke-line-control'
                  }
                />
                <Icon x={8} y={7} width={16} height={16} className="text-fg-tertiary" />
                <text x={30} y={19.5} className="fill-fg text-[12px]">
                  {shortName(n.value, 19)}
                </text>
              </g>
            );
          })}
          {selected && <EdgeLabel edge={selected} width={graph.width} />}
        </svg>
      </div>
      <ul
        aria-label={t('investigation.links.list', 'Links stated in the file')}
        className="mt-4 divide-y divide-line-subtle border-t border-line px-2"
      >
        {shown.map(e => (
          <li
            key={e.id}
            className={`grid items-start gap-x-4 gap-y-1 rounded-control px-2 py-2.5 text-sm @xl/view:grid-cols-[minmax(0,1fr)_auto] ${e.id === selected?.id ? 'bg-primary-subtle' : ''}`}
          >
            <button
              type="button"
              aria-current={e.id === selected?.id ? 'true' : undefined}
              onClick={() => showSources(e.id, e.sources)}
              className={`rounded-xs text-left text-fg hover:text-primary-fg ${FOCUS_RING}`}
            >
              <span className="font-medium">{names.get(e.from)}</span> –{' '}
              <span className="font-medium">{names.get(e.to)}</span>
              <span className="block text-fg-secondary">{e.relation}</span>
            </button>
            <SourceMarkers
              {...{ docById, focus, showSources }}
              sources={e.sources}
              focusKey={e.id}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function EdgeLabel({ edge, width }) {
  const text = shortName(edge.relation, 34);
  const w = text.length * 6.1 + 14;
  const x = Math.max(2, Math.min(width - w - 2, edge.mid.x - w / 2));
  return (
    <g className="pointer-events-none">
      <rect
        x={x}
        y={edge.mid.y - 11}
        width={w}
        height={22}
        rx={4}
        className="fill-bg stroke-primary-fg"
      />
      <text x={x + w / 2} y={edge.mid.y + 4} textAnchor="middle" className="fill-fg text-[11px]">
        {text}
      </text>
    </g>
  );
}

export default LinksView;
