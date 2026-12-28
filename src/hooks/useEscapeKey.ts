import { useEffect, useRef } from 'react';

type EscapeEntry = {
  id: symbol;
  handler: () => void;
};

// Module-level LIFO stack so pressing Escape only dismisses the topmost open modal/popover
const escapeStack: EscapeEntry[] = [];
let listenerAttached = false;

function handleGlobalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  if (escapeStack.length === 0) return;
  const top = escapeStack[escapeStack.length - 1];
  e.preventDefault();
  top.handler();
}

function attachIfNeeded() {
  if (listenerAttached || typeof window === 'undefined') return;
  window.addEventListener('keydown', handleGlobalKeyDown);
  listenerAttached = true;
}

function detachIfEmpty() {
  if (!listenerAttached || escapeStack.length > 0 || typeof window === 'undefined') return;
  window.removeEventListener('keydown', handleGlobalKeyDown);
  listenerAttached = false;
}

/**
 * Dismisses a popup/modal/popover when the user presses Escape.
 * Supports stacked modals: only the most recently opened popup closes per Escape press.
 */
export function useEscapeKey(active: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const entry: EscapeEntry = {
      id: Symbol('escape'),
      handler: () => onCloseRef.current(),
    };
    escapeStack.push(entry);
    attachIfNeeded();

    return () => {
      const idx = escapeStack.findIndex((item) => item.id === entry.id);
      if (idx >= 0) escapeStack.splice(idx, 1);
      detachIfEmpty();
    };
  }, [active]);
}
