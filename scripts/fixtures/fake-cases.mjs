// The stand-in engines' expert (0.5.7 D1, ux/briefs/cases-057-brief.md): what a model given a mission's request (or a
// person's message at an expert's desk) does with `workbench-bot`, played by rules for the rigs (scripts/cases-check.ts,
// scripts/experts-check.ts). It talks to the gateway only through the tool, through the engine's own command runner
// (so a grant's broker decides the line as it would a model's).
//
// Directives anywhere in the request (a mission's purpose is the person's words and reaches the request as they are):
//   [[case-file <arguments>]]  runs `workbench-bot case file <arguments>` (any number, in order)
//   [[remember <text>]]        runs `workbench-bot remember --text '<text>'`
//   [[case-status]]            runs `workbench-bot status`
//   [[quiet]]                  files nothing and answers "새로 알릴 것 없음"
// Any other request answers null and the engine answers as before.

const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

/** The answer for this request, or null. `run(command)` runs a command line as the engine's tool would and gives { code, output }. */
export async function casesTurn(text, run) {
  const directives = [...text.matchAll(/\[\[(case-file|remember|case-status|quiet)(?: ([^\]]*))?\]\]/g)];
  if (!directives.length) return null;
  const lines = [];
  for (const [, kind, rest] of directives) {
    if (kind === "quiet") continue;
    const line = kind === "case-file" ? `workbench-bot case file ${rest ?? ""}`.trim() : kind === "remember" ? `workbench-bot remember --text ${quote(rest ?? "")}` : "workbench-bot status";
    const result = await run(line);
    lines.push(`$ ${line}`, `(종료 ${result.code}) ${String(result.output ?? "").trim()}`);
  }
  if (directives.every(([, kind]) => kind === "quiet")) lines.push("새로 알릴 것 없음");
  return `${lines.join("\n")}\n`;
}
