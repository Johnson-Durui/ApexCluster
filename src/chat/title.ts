/** The first line of a message as a title: whole words, and a mark where something was left out. */
export function titleOf(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0]!.trim();
  const letters = Array.from(line);
  if (letters.length <= 48) return line;
  const cut = letters.slice(0, 47).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space > 28 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
