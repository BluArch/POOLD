export function demoBuyerIds(organizerId: string) {
  return ["demo-maya", "demo-jordan", "demo-alex", "demo-priya"].filter(
    (id) => id !== organizerId,
  );
}
