import { useRef } from 'react';

// A touch can generate a click at the old coordinates after a live list moves.
// Stable React keys keep each DOM node attached to its original row.
export function usePressGuard() {
  const pressed = useRef(null);
  const action = event => event.target.closest('button, .delete-btn') || event.currentTarget;
  return {
    onPointerDownCapture(event) {
      if (event.isPrimary !== false) pressed.current = action(event);
    },
    onPointerCancelCapture() {
      pressed.current = null;
    },
    onClickCapture(event) {
      const target = pressed.current;
      pressed.current = null;
      // Keyboard and assistive activation have no corresponding pointer press.
      if (event.detail && target && target !== action(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  };
}
