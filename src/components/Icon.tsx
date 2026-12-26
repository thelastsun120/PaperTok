import type { ReactNode } from 'react';

const ICONS = {
  plus: <><path d="M8 3v10M3 8h10" /></>,
  search: <><circle cx="7" cy="7" r="4.2" /><path d="m10.2 10.2 3.3 3.3" /></>,
  folder: <><path d="M2.5 4.5h4l1.4 1.5h5.6v6.5h-11z" /></>,
  folderOpen: <><path d="M2.5 6V4h4l1.4 1.5h5.1V7" /><path d="m2 7 1 5.5h9.5l1.5-5.5z" /></>,
  edit: <><path d="m3 11.8-.5 2 2-.5L13 4.8 11.2 3z" /></>,
  close: <><path d="m4 4 8 8M12 4l-8 8" /></>,
  settings: <><circle cx="8" cy="8" r="2.2" /><path d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1 1M11.2 11.2l1 1M12.2 3.8l-1 1M4.8 11.2l-1 1" /></>,
  sliders: <><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /><circle cx="5.5" cy="4.5" r="1.2" fill="currentColor" stroke="none" /><circle cx="10.5" cy="8" r="1.2" fill="currentColor" stroke="none" /><circle cx="6.5" cy="11.5" r="1.2" fill="currentColor" stroke="none" /></>,
  file: <><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3M6 9h4" /></>,
  book: <><path d="M2.5 3.5h4A2 2 0 0 1 8 5.5v8A2 2 0 0 0 6.5 11h-4z" /><path d="M13.5 3.5h-4A2 2 0 0 0 8 5.5v8a2 2 0 0 1 1.5-2.5h4z" /></>,
  copy: <><rect x="5" y="5" width="8" height="9" rx="1" /><path d="M11 5V2.5H3v9h2" /></>,
  download: <><path d="M8 2.5v7M5 7l3 3 3-3M3 12.5h10" /></>,
  external: <><path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5" /><path d="M11 9v4.5H2.5V5H7" /></>,
  refresh: <><path d="M12.8 6.2A5 5 0 0 0 4 4.8L2.5 6.3M3.2 9.8A5 5 0 0 0 12 11.2l1.5-1.5" /><path d="M2.5 3v3.3h3.3M13.5 13v-3.3h-3.3" /></>,
  expand: <><path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" /></>,
  panel: <><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="M5.5 3v10" /></>,
  list: <><path d="M5 4h8.5M5 8h8.5M5 12h8.5" /><circle cx="2.8" cy="4" r=".7" fill="currentColor" /><circle cx="2.8" cy="8" r=".7" fill="currentColor" /><circle cx="2.8" cy="12" r=".7" fill="currentColor" /></>,
  grid: <><rect x="2.5" y="2.5" width="4.5" height="4.5" rx=".8" /><rect x="9" y="2.5" width="4.5" height="4.5" rx=".8" /><rect x="2.5" y="9" width="4.5" height="4.5" rx=".8" /><rect x="9" y="9" width="4.5" height="4.5" rx=".8" /></>,
  home: <><path d="m2.5 7 5.5-4.5L13.5 7" /><path d="M4 6v7.5h8V6M6.5 13.5V9.5h3v4" /></>,
  compass: <><circle cx="8" cy="8" r="5.5" /><path d="m10 6-1.2 2.8L6 10l1.2-2.8z" /></>,
  sparkles: <><path d="M8 2.5 9.3 5.7 12.5 7l-3.2 1.3L8 11.5 6.7 8.3 3.5 7l3.2-1.3z" /><path d="m12.5 10 .5 1.2 1.2.5-1.2.5-.5 1.2-.5-1.2-1.2-.5 1.2-.5z" /></>,
  star: <><path d="m8 2.2 1.8 3.6 4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.8.7-4-2.9-2.8 4-.6z" /></>,
  check: <><path d="m3 8.2 3.2 3.2L13 4.8" /></>,
  chevronDown: <><path d="m4 6 4 4 4-4" /></>,
  chevronUp: <><path d="m4 10 4-4 4 4" /></>,
  chevronRight: <><path d="m6 4 4 4-4 4" /></>,
  arrowUp: <><path d="M8 13V3M4.5 6.5 8 3l3.5 3.5" /></>,
  arrowDown: <><path d="M8 3v10M4.5 9.5 8 13l3.5-3.5" /></>,
  clock: <><circle cx="8" cy="8" r="5.5" /><path d="M8 4.8V8l2.3 1.5" /></>,
  layers: <><path d="m8 2.5 5.5 2.8L8 8 2.5 5.3z" /><path d="m2.5 8 5.5 2.8L13.5 8M2.5 10.7 8 13.5l5.5-2.8" /></>,
  database: <><ellipse cx="8" cy="4" rx="5" ry="1.8" /><path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8" /></>,
  cpu: <><rect x="4" y="4" width="8" height="8" rx="1.2" /><rect x="6.2" y="6.2" width="3.6" height="3.6" rx=".5" /><path d="M6 1.8V4M10 1.8V4M6 12v2.2M10 12v2.2M1.8 6H4M1.8 10H4M12 6h2.2M12 10h2.2" /></>,
  palette: <><path d="M8 2.3a5.7 5.7 0 1 0 0 11.4c.9 0 1.4-.6 1.4-1.2 0-.9-.9-1.2-.5-2.1.3-.7 1-.9 2-.9h.8A2.3 2.3 0 0 0 13.5 7.7C13.2 4.7 11 2.3 8 2.3Z" /><circle cx="5.4" cy="6" r=".6" fill="currentColor" /><circle cx="8" cy="4.8" r=".6" fill="currentColor" /><circle cx="10.6" cy="6" r=".6" fill="currentColor" /></>,
  info: <><circle cx="8" cy="8" r="5.5" /><path d="M8 7.2v3.6M8 4.8h.01" /></>,
  sun: <><circle cx="8" cy="8" r="2.8" /><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" /></>,
  moon: <><path d="M12.6 10.2A5.4 5.4 0 0 1 5.8 3.4a5.4 5.4 0 1 0 6.8 6.8Z" /></>,
  trash: <><path d="M2.8 4h10.4M6 4V2.5h4V4M4.3 4l.6 9h6.2l.6-9M6.7 6.5v4M9.3 6.5v4" /></>,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export default function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return (
    <svg
      className={`ui-icon ${className}`}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  );
}
