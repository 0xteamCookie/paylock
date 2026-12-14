import type { SVGProps } from 'react';

const I = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" focusable="false" {...p} />;

export const IconClose = () => <I><path d="m3.5 3.5 9 9m0-9-9 9" /></I>;
export const IconChevron = () => <I><path d="m4 6 4 4 4-4" /></I>;
export const IconCheck = () => <I><path d="m3 8.5 3 3 7-7" /></I>;
export const IconCalendar = () => <I><rect x="2" y="3" width="12" height="11" /><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" /></I>;
export const IconLeft = () => <I><path d="m10 3.5-4.5 4.5 4.5 4.5" /></I>;
export const IconRight = () => <I><path d="m6 3.5 4.5 4.5-4.5 4.5" /></I>;
export const IconSort = ({ dir }: { dir: 'asc' | 'desc' | null }) => (
  <I><path d="m5 6 3-3 3 3" opacity={dir === 'desc' ? 0.3 : 1} /><path d="m5 10 3 3 3-3" opacity={dir === 'asc' ? 0.3 : 1} /></I>
);
export const IconMore = () => <I stroke="none" fill="currentColor"><rect x="2" y="7" width="2.5" height="2.5" /><rect x="6.75" y="7" width="2.5" height="2.5" /><rect x="11.5" y="7" width="2.5" height="2.5" /></I>;
export const IconInfo = () => <I><rect x="2" y="2" width="12" height="12" /><path d="M8 7v4.5M8 4.5v1.2" /></I>;
export const IconWarn = () => <I><path d="M8 2 14.5 13.5h-13z" /><path d="M8 6.5v3.5M8 11.3v1.2" /></I>;
