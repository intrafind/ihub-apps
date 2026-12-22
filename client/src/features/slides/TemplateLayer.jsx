// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/* eslint-disable @eslint-react/no-array-index-key -- a template's shapes have no ids */
import { pt } from './slideStyle';

/**
 * What the slide's template draws behind it: the background and the pictures,
 * shapes, lines and fixed texts of its slide master and layout (see
 * `readTemplateLook`). Purely decorative, so hidden from screen readers.
 */

/** CSS position of a box in per cent of the slide. */
export function boxStyle(box) {
  if (!box) return null;
  return {
    left: `${box.left}%`,
    top: `${box.top}%`,
    width: `${box.width}%`,
    height: `${box.height}%`
  };
}

/** CSS background of a template background. */
export function backgroundStyle(background, fallback) {
  if (background?.image) {
    return {
      backgroundColor: fallback,
      backgroundImage: `url("${background.image}")`,
      backgroundSize: '100% 100%'
    };
  }
  if (background?.gradient) return { background: background.gradient };
  return { background: background?.color || fallback };
}

function transformOf(item) {
  const parts = [];
  if (item.box.rotate) parts.push(`rotate(${item.box.rotate}deg)`);
  if (item.box.flipH) parts.push('scaleX(-1)');
  if (item.box.flipV) parts.push('scaleY(-1)');
  return parts.length ? parts.join(' ') : undefined;
}

const JUSTIFY = { t: 'flex-start', ctr: 'center', b: 'flex-end' };
const ALIGN = { l: 'left', ctr: 'center', r: 'right', just: 'justify' };

function Decoration({ item, ink }) {
  const style = { ...boxStyle(item.box), transform: transformOf(item) };
  if (item.kind === 'image') {
    return <img src={item.src} alt="" className="absolute object-fill" style={style} />;
  }
  if (item.kind === 'line') {
    const { width, height } = item.box;
    const color = item.stroke.color;
    const weight = pt(item.strokeWidth);
    // A flat box is a straight rule: a border, which every browser draws at any size.
    if (!height || !width) {
      return (
        <div
          className="absolute"
          style={{
            ...style,
            opacity: item.stroke.alpha,
            ...(height
              ? { borderLeft: `${weight} solid ${color}` }
              : { borderTop: `${weight} solid ${color}` })
          }}
        />
      );
    }
    // Otherwise the line runs across its box from corner to corner.
    return (
      <svg
        className="absolute overflow-visible"
        style={style}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <line
          x1="0"
          y1="0"
          x2="100"
          y2="100"
          stroke={color}
          strokeOpacity={item.stroke.alpha}
          style={{ strokeWidth: pt(item.strokeWidth) }}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    );
  }
  return (
    <div
      className="absolute flex flex-col overflow-hidden"
      style={{
        ...style,
        background: item.fill?.gradient || item.fill?.color,
        backgroundImage: item.fill?.image ? `url("${item.fill.image}")` : undefined,
        backgroundSize: item.fill?.image ? '100% 100%' : undefined,
        opacity: item.fill?.alpha ?? 1,
        borderRadius: item.radius || undefined,
        border: item.stroke ? `${pt(item.strokeWidth)} solid ${item.stroke.color}` : undefined,
        justifyContent: JUSTIFY[item.anchor] || 'flex-start',
        textAlign: ALIGN[item.align] || 'left',
        color: item.textColor || ink,
        fontSize: pt(item.textSize),
        padding: item.text ? `${pt(3.6)} ${pt(7.2)}` : undefined,
        whiteSpace: 'pre-line',
        lineHeight: 1.2
      }}
    >
      {item.text}
    </div>
  );
}

/**
 * @param {Object} props
 * @param {Array} props.decorations - From the slide's look.
 * @param {string} props.ink - Text colour for fixed texts without their own.
 */
export default function TemplateLayer({ decorations, ink }) {
  if (!decorations?.length) return null;
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {decorations.map((item, i) => (
        <Decoration key={i} item={item} ink={ink} />
      ))}
    </div>
  );
}

export { JUSTIFY };
