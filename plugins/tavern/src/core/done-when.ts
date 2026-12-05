const heading = /(^|\n|[.!?][ \t]+)[ \t]*(?:#+[ \t]*)?done when\b[ \t]*(:?)/i;
const bullet = /^[ \t]*(?:[-*•]|\d+[.)])[ \t]+(.+)$/;

/** The done-when items a goal states under a "Done when" heading: its bullets, or its inline text and the lines that continue it. */
export function doneWhenFromGoal(goal: string): string[] {
  const match = heading.exec(goal);
  if (!match || (/[.!?]/.test(match[1]) && !match[2])) return [];
  const [first, ...lines] = goal.slice(match.index + match[0].length).split("\n");
  const items = first.trim() ? [first.trim()] : [];
  let i = 0;
  if (!items.length) {
    let next = 0;
    while (next < lines.length && !lines[next].trim()) next++;
    if (bullet.test(lines[next] ?? "")) i = next;
  }
  const bullets: string[] = [];
  for (; i < lines.length && bullet.test(lines[i]); i++) bullets.push(bullet.exec(lines[i])![1].trim());
  if (bullets.length) items.push(...bullets);
  else {
    const paragraph: string[] = [];
    for (; i < lines.length && lines[i].trim(); i++) paragraph.push(lines[i].trim());
    if (paragraph.length) items[0] = [...items, ...paragraph].join(" ");
  }
  return [...new Set(items)];
}
