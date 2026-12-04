/**
 * The three AI change icons: a note (pencil), keep (check), and undo (x). One drawing each, in
 * the control ink; the editor's action row builds them as DOM and the draft's controls as React.
 */
export type AiIconName = 'note' | 'keep' | 'undo';

const drawings: Record<AiIconName, readonly string[]> = {
  note: ['M3 13l.8-3.2 7.4-7.4a1.3 1.3 0 0 1 1.8 0l.6.6a1.3 1.3 0 0 1 0 1.8l-7.4 7.4L3 13Z', 'M9.4 3.4l3.2 3.2'],
  keep: ['M3.5 8.5 6.5 11.5 12.5 4.5'],
  undo: ['M4.5 4.5l7 7', 'M11.5 4.5l-7 7'],
};

const size = 16;

function draw(svg: SVGSVGElement, name: AiIconName) {
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of drawings[name]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** The icon as the editor's widget row writes it. */
export function aiIcon(name: AiIconName): SVGSVGElement {
  return draw(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), name);
}

/** The icon as a React control draws it. */
export function AiIcon({ name }: { name: AiIconName }) {
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {drawings[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
