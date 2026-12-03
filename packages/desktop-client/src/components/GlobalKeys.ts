import { useEffect } from 'react';

import * as Platform from '@actual-app/core/shared/platform';

import { isAstroBudget } from '#astro-budget-mode';
import { useNavigate } from '#hooks/useNavigate';
import { redo, undo } from '#undo';

export function GlobalKeys() {
  const navigate = useNavigate();
  useEffect(() => {
    const handleKeys = (e: KeyboardEvent) => {
      if (
        isAstroBudget &&
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.defaultPrevented &&
        !e.repeat
      ) {
        const editing =
          e.target instanceof HTMLElement &&
          e.target.closest(
            'input, textarea, [contenteditable]:not([contenteditable="false"])',
          );
        const key = e.key.toLowerCase();
        if (!editing && (key === 'z' || (key === 'y' && e.ctrlKey))) {
          e.preventDefault();
          if (key === 'y' || e.shiftKey) redo();
          else undo();
        }
        return;
      }
      if (Platform.isBrowser) {
        return;
      }

      if (e.metaKey) {
        switch (e.key) {
          case '1':
            void navigate('/budget');
            break;
          case '2':
            void navigate('/reports');
            break;
          case '3':
            void navigate('/accounts');
            break;
          case ',':
            if (Platform.OS === 'mac') {
              void navigate('/settings');
            }
            break;
          default:
        }
      }
    };

    document.addEventListener('keydown', handleKeys);

    return () => document.removeEventListener('keydown', handleKeys);
  }, [navigate]);

  return null;
}
