import { autoUpdate, flip, offset, shift, size, useFloating, type Placement } from '@floating-ui/react-dom';

/** Anchored overlay (listbox, menu, tooltip). Fixed strategy so it escapes overflow containers. */
export function useAnchored(open: boolean, placement: Placement = 'bottom-start', { matchWidth = false, gap = 4 } = {}) {
  return useFloating({
    open,
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(gap),
      flip({ padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableHeight, rects, elements }) {
          elements.floating.style.maxHeight = `${Math.max(120, Math.min(320, availableHeight))}px`;
          if (matchWidth) elements.floating.style.minWidth = `${rects.reference.width}px`;
        },
      }),
    ],
  });
}
