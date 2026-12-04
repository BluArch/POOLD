/**
 * Puts the items someone searched for first. `focus` is what they searched:
 * one or more names separated by "|", each matched by its words, in any order
 * and any case ("chick" matches "Chickpeas").
 */
export function focusFirst<T extends { name: string }>(
  items: T[],
  focus?: string | null,
): T[] {
  const terms = (focus ?? "")
    .split("|")
    .map((t) => t.toLowerCase().split(/\s+/).filter(Boolean))
    .filter((words) => words.length);
  if (!terms.length) return items;
  const hit = (name: string) => {
    const n = name.toLowerCase();
    return terms.some((words) => words.every((w) => n.includes(w)));
  };
  return [...items.filter((i) => hit(i.name)), ...items.filter((i) => !hit(i.name))];
}
