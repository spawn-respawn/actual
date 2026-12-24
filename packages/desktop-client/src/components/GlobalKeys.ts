import { useEffect } from 'react';

import * as Platform from '@actual-app/core/shared/platform';

import { isAstroBudget } from '#astro-budget-mode';
import { useNavigate } from '#hooks/useNavigate';
import { redo, undo } from '#undo';

export function GlobalKeys() {
  const navigate = useNavigate();
  useEffect(() => {
    const handleKeys = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (
        isAstroBudget &&
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.defaultPrevented &&
        !e.repeat &&
        (key === 'z' || (key === 'y' && e.ctrlKey))
      ) {
        const editing =
          e.target instanceof HTMLElement &&
          e.target.closest(
            'input, textarea, [contenteditable]:not([contenteditable="false"])',
          );
        if (!editing) {
          e.preventDefault();
          if (key === 'y' || e.shiftKey) redo();
          else undo();
        }
        return;
      }
      if (Platform.isBrowser && !isAstroBudget) {
        return;
      }

      if (e.metaKey || (isAstroBudget && e.ctrlKey)) {
        let path: string | null = null;
        switch (e.key) {
          case '1':
            path = '/budget';
            break;
          case '2':
            path = '/reports';
            break;
          case '3':
            path = '/accounts';
            break;
          case ',':
            path = '/settings';
            break;
          default:
        }
        if (path) {
          if (isAstroBudget) e.preventDefault();
          void navigate(path);
        }
      }
    };

    document.addEventListener('keydown', handleKeys);

    return () => document.removeEventListener('keydown', handleKeys);
  }, [navigate]);

  return null;
}
