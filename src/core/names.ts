import { UserError } from './errors.ts';

const MAX_LISTED = 30;

/** Ignores case, spacing and punctuation, so "to do" finds "To-Do". */
const simplify = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const quote = (names: string[]) => {
  const shown = names.slice(0, MAX_LISTED).map((name) => `"${name}"`);
  if (names.length > MAX_LISTED) shown.push(`and ${names.length - MAX_LISTED} more`);
  return shown.join(', ');
};

/**
 * Finds the one item that a name or ID refers to.
 *
 * It never guesses. When there is no match, or more than one, the error lists
 * the options so that the model can choose the right one or ask the user.
 */
export function find<T extends { id: string }>(
  kind: string,
  items: T[],
  query: string,
  nameOf: (item: T) => string,
): T {
  const byId = items.find((item) => item.id === query);
  if (byId) return byId;

  const wanted = query.trim().toLowerCase();
  let matches = items.filter((item) => nameOf(item).trim().toLowerCase() === wanted);
  if (matches.length === 0 && simplify(query)) {
    matches = items.filter((item) => simplify(nameOf(item)) === simplify(query));
  }

  const [match, ...others] = matches;
  if (match && others.length === 0) return match;

  if (match) {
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
