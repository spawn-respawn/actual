/// <reference path="../../../typings/pegjs.ts" />

import { parse as parseCleanup } from './cleanup-template.pegjs';
import { parse as parseFunding } from './goal-template.pegjs';

export function readLegacyAutomationLines(note: string) {
  const funding: unknown[] = [];
  const cleanup: Array<{
    role: 'source' | 'sink' | 'overspend';
    name: string | null;
    weight?: number;
  }> = [];
  let description: string[] = [];
  const invalidLines: number[] = [];
  note.split('\n').forEach((line, index) => {
    const text = line.trim();
    const directive = text
      .match(/^#(goal|template|cleanup)\b/i)?.[1]
      ?.toLowerCase();
    if (!directive) {
      if (text) description.push(line.trimEnd());
      else description = [];
      return;
    }
    try {
      if (directive === 'cleanup') {
        const row: {
          type: 'source' | 'sink' | null;
          group: string | null;
          weight?: number;
        } = parseCleanup(text);
        cleanup.push({
          role: row.type ?? 'overspend',
          name: row.group?.trim() || null,
          weight: row.weight,
        });
      } else {
        const raw: Record<string, unknown> = parseFunding(text);
        // The parser emits null for omitted optional fields.
        const template = Object.fromEntries(
          Object.entries(raw).filter(
            ([key, value]) =>
              value != null || (key === 'priority' && raw.type === 'remainder'),
          ),
        );
        if (template.limit && typeof template.limit === 'object') {
          const limit = Object.fromEntries(
            Object.entries(template.limit).filter(([, value]) => value != null),
          );
          template.limit = { hold: false, ...limit };
        }
        if (description.length) template.description = description.join('\n');
        funding.push(template);
      }
    } catch {
      invalidLines.push(index + 1);
    }
    description = [];
  });
  return { funding, cleanup, invalidLines };
}
