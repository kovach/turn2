// The game keeps each Power's resolution rules (including its local helpers)
// under a named comment. Keep line numbers and source intact for the reader.
export function powerCards(source: string) {
  const lines = source.split(/\r?\n/);
  const minor = lines.indexOf("minor-deck");
  const result = [];
  for (const [index, line] of lines.entries()) {
    const id = /^\s*\+card ([\w-]+),/.exec(line)?.[1];
    if (!id) continue;
    const definition = [line];
    while (
      lines[index + definition.length]?.trimStart().startsWith("+power:")
    ) {
      definition.push(lines[index + definition.length]!);
    }
    const attrs = [
      ...definition.join(" ").matchAll(/\+power:(\w+) ([\w-]+) ([\w-]+)/g),
    ].filter((m) => m[2] === id);
    const attr = (key: string) => attrs.find((m) => m[1] === key)?.[3];
    const start = lines.findIndex((l) => l.startsWith(`resolve S ${id} `));
    if (start < 0) throw Error(`Missing resolution for ${id}`);
    let end = start,
      title = start - 1;
    while (lines[end]?.trim() && !lines[end]!.startsWith("--")) end++;
    while (
      title > 0 &&
      !lines[title]!.includes(': "') &&
      lines[title]!.startsWith("--")
    )
      title--;
    const description = lines
      .slice(title, start)
      .map((l) => l.replace(/^--\s*/, ""))
      .join(" ");
    const [name, effect] = description.split(': "');
    if (!name || !effect || !attr("cost") || !attr("speed"))
      throw Error(`Missing card details for ${id}`);
    result.push({
      id,
      name,
      effect: effect.replace(/"$/, ""),
      type: index < minor ? "Unique" : "Minor",
      cost: attr("cost"),
      speed: attr("speed"),
      range: attr("range"),
      source: attr("source"),
      target: attr("target"),
      elements: attrs.filter((m) => m[1] === "element").map((m) => m[3]!),
      rules: lines.slice(start, end),
      line: start + 1,
      definition,
      definitionLine: index + 1,
    });
  }
  return result;
}
