import { UserError } from './errors.ts';

export type Named = { id: string } & ({ name: string } | { title: string });

const MAX_LISTED = 30;

export const nameOf = (item: Named) => ('title' in item ? item.title : item.name);

/** Ignores case, spacing and punctuation, so "to do" finds "To-Do". */
const simplify = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const quote = (names: string[]) => {
  const shown = names.slice(0, MAX_LISTED).map((name) => `"${name}"`);
  if (names.length > MAX_LISTED) shown.push(`and ${names.length - MAX_LISTED} more`);
  return shown.join(', ');
};

/** Every item that a name or ID could refer to, closest spelling first. */
export function match<T extends Named>(items: T[], query: string): T[] {
  const byId = items.filter((item) => item.id === query);
  if (byId.length > 0) return byId;

  const wanted = query.trim().toLowerCase();
  const exact = items.filter((item) => nameOf(item).trim().toLowerCase() === wanted);
  if (exact.length > 0 || !simplify(query)) return exact;

  return items.filter((item) => simplify(nameOf(item)) === simplify(query));
}

/**
 * Finds the one item that a name or ID refers to.
 *
 * It never guesses. When there is no match, or more than one, the error lists
 * the options so that the model can choose the right one or ask the user.
 */
export function find<T extends Named>(kind: string, items: T[], query: string): T {
  const matches = match(items, query);
  const [first] = matches;
  if (first && matches.length === 1) return first;

  if (first) {
    const ids = matches.map((item) => item.id).join(', ');
    throw new UserError(
      `${matches.length} ${kind}s are called "${query}". Use an ID instead: ${ids}.`,
    );
  }
  throw new UserError(
    items.length > 0
      ? `No ${kind} called "${query}". Available: ${quote(items.map(nameOf))}.`
      : `No ${kind} called "${query}". There are no ${kind}s yet.`,
  );
}
