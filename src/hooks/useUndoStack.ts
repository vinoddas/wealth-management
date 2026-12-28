import { useCallback, useEffect, useRef, useState } from 'react';

export interface UndoAction {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

const MAX_HISTORY = 25;

function isTextInputElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if ((el as HTMLElement).isContentEditable) return true;
  if (tag === 'input') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    // Let native browser text undo work inside editable inputs, but allow Ctrl+Z on checkboxes/radios/buttons
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(type);
  }
  return false;
}

export function useUndoStack(options: {
  enabled: boolean;
  onStatus?: (msg: string, opts?: { showUndo?: boolean; showRedo?: boolean }) => void;
}) {
  const { enabled, onStatus } = options;
  const pastRef = useRef<UndoAction[]>([]);
  const futureRef = useRef<UndoAction[]>([]);
  const busyRef = useRef(false);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  const [counts, setCounts] = useState({ past: 0, future: 0 });
  const [busy, setBusy] = useState(false);

  const syncCounts = useCallback(() => {
    setCounts({ past: pastRef.current.length, future: futureRef.current.length });
  }, []);

  const push = useCallback(
    (action: UndoAction) => {
      pastRef.current = [...pastRef.current.slice(-(MAX_HISTORY - 1)), action];
      futureRef.current = [];
      syncCounts();
    },
    [syncCounts]
  );

  const clear = useCallback(() => {
    pastRef.current = [];
    futureRef.current = [];
    syncCounts();
  }, [syncCounts]);

  const undo = useCallback(async () => {
    if (!enabled || busyRef.current || pastRef.current.length === 0) return;
    const action = pastRef.current[pastRef.current.length - 1];
    busyRef.current = true;
    setBusy(true);
    try {
      await action.undo();
      pastRef.current = pastRef.current.slice(0, -1);
      futureRef.current = [...futureRef.current.slice(-(MAX_HISTORY - 1)), action];
      syncCounts();
      onStatusRef.current?.(`Undid: ${action.label}`, { showRedo: true });
    } catch (err) {
      console.error('Undo failed:', err);
      onStatusRef.current?.(`Could not undo: ${action.label}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [enabled, syncCounts]);

  const redo = useCallback(async () => {
    if (!enabled || busyRef.current || futureRef.current.length === 0) return;
    const action = futureRef.current[futureRef.current.length - 1];
    busyRef.current = true;
    setBusy(true);
    try {
      await action.redo();
      futureRef.current = futureRef.current.slice(0, -1);
      pastRef.current = [...pastRef.current.slice(-(MAX_HISTORY - 1)), action];
      syncCounts();
      onStatusRef.current?.(`Redid: ${action.label}`, { showUndo: true });
    } catch (err) {
      console.error('Redo failed:', err);
      onStatusRef.current?.(`Could not redo: ${action.label}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [enabled, syncCounts]);

  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      if (isTextInputElement(document.activeElement)) return;

      const isRedo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey);
      const isUndo = key === 'z' && !e.shiftKey;

      if (isUndo && pastRef.current.length > 0) {
        e.preventDefault();
        void undo();
      } else if (isRedo && futureRef.current.length > 0) {
        e.preventDefault();
        void redo();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, undo, redo]);

  return {
    push,
    undo,
    redo,
    clear,
    busy,
    canUndo: counts.past > 0,
    canRedo: counts.future > 0,
  };
}
