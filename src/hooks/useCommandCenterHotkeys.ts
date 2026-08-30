/**
 * useCommandCenterHotkeys — keyboard navigation for the Command Center.
 *
 *   ↑ / ↓   move selection through the on-screen batch order
 *   Enter   open the inspector for the selected batch
 *   A       run the state-aware action... "assign" (opens inspector Vehicle tab)
 *   D       dispatch the selected batch
 *   Space   toggle multi-select of the selected batch
 *   Esc     clear selection / close inspector
 *
 * "/" and ⌘K are handled by CommandCenterSearch. Keys are ignored while typing.
 */

import { useEffect } from 'react';
import type { DeliveryBatch } from '@/types';
import { useCommandCenterStore } from '@/stores/commandCenterStore';
import { useBatchActions } from '@/lib/batchActions';

function isTypingTarget(el: EventTarget | null): boolean {
  const node = el as HTMLElement | null;
  if (!node) return false;
  return node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.isContentEditable;
}

export function useCommandCenterHotkeys(batches: DeliveryBatch[]) {
  const { run } = useBatchActions();

  useEffect(() => {
    const byId = new Map(batches.map((b) => [b.id, b]));

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;

      const store = useCommandCenterStore.getState();
      const order = store.visibleOrder;
      const current = store.selectedBatchId;

      const move = (delta: number) => {
        if (order.length === 0) return;
        const idx = current ? order.indexOf(current) : -1;
        const nextIdx = idx < 0 ? 0 : Math.min(order.length - 1, Math.max(0, idx + delta));
        const nextId = order[nextIdx];
        // select() toggles on same id, so only call when moving to a different batch
        if (nextId && nextId !== current) store.select(nextId);
      };

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          move(1);
          break;
        case 'ArrowUp':
          e.preventDefault();
          move(-1);
          break;
        case 'Enter':
          if (current) {
            e.preventDefault();
            store.openInspector(current);
          }
          break;
        case 'Escape':
          if (store.multiSelectMode) store.enterMultiSelect(false);
          else if (current) store.select(null);
          break;
        case ' ':
          if (current) {
            e.preventDefault();
            if (!store.multiSelectMode) store.enterMultiSelect(true);
            store.toggleSelect(current);
          }
          break;
        case 'a':
        case 'A': {
          const b = current && byId.get(current);
          if (b) {
            e.preventDefault();
            run('assign', b);
          }
          break;
        }
        case 'd':
        case 'D': {
          const b = current && byId.get(current);
          if (b) {
            e.preventDefault();
            run('dispatch', b);
          }
          break;
        }
        default:
          break;
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [batches, run]);
}
