import { stripVTControlCharacters } from "node:util";
import type { ModelOption } from "@workbench/contracts";

// `agy models`: the list a signed-in agy gives without a conversation. Since agy 1.5 every row is
// `<id><TAB><name>` and the id carries the thinking level (`gemini-4-neon-xhigh`, "Gemini 4 Neon (XHigh)"), while a
// conversation's own selectors (ACP config options) take the model (`gemini-4-neon`) and the level (`xhigh`) apart.
// The rows are read here and grouped into that same shape — a model with the levels it offers — so the picker shows
// one row per model with its 추론 강도, and what is picked is what the conversation's selectors accept.
// 0.6.3 read none of the tab-separated rows: the list stayed empty and the level could not be chosen (0.6.4 G1).

/** The thinking levels, weakest first (the order the picker shows them in). */
export const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORT_ORDER)[number];

const ID_EFFORT = new RegExp(`^(.+)-(${EFFORT_ORDER.join("|")})$`);
/** How a row's name says its level: "(Low)", "(XHigh)", "(Extra)", "(Extra High)" … */
const NAME_EFFORT = /\s*\(\s*(none|minimal|low|medium|high|x-?high|extra(?:\s+high)?|max(?:imum)?)\s*\)\s*$/i;
const nameEffort = (label: string): Effort | null => {
  const word = NAME_EFFORT.exec(label)?.[1]?.toLowerCase().replace(/[\s-]/g, "");
  if (!word) return null;
  if (word === "extra" || word === "extrahigh" || word === "xhigh") return "xhigh";
  if (word === "maximum") return "max";
  return (EFFORT_ORDER as readonly string[]).includes(word) ? (word as Effort) : null;
};

type Row = { id: string; label: string; isDefault: boolean };

/**
 * Rows whose ids end in a thinking level become one model with those levels. A row joins its base when its name says
 * the level ("… (High)") or another row shares the base; a lone id that merely ends like a level stays a model of its
 * own. Models keep the order their first row came in.
 */
export function groupEfforts(rows: Row[]): ModelOption[] {
  const bases = new Map<string, number>();
  for (const row of rows) {
    const base = ID_EFFORT.exec(row.id)?.[1];
    if (base) bases.set(base, (bases.get(base) ?? 0) + 1);
  }
  const models = new Map<string, ModelOption>();
  for (const row of rows) {
    const match = ID_EFFORT.exec(row.id);
    const said = nameEffort(row.label);
    const grouped = match && (said !== null || (bases.get(match[1]!) ?? 0) > 1);
    const id = grouped ? match![1]! : row.id;
    const effort = grouped ? (match![2] as Effort) : null;
    const label = grouped ? (said !== null ? row.label.replace(NAME_EFFORT, "").trim() : row.label === row.id ? id : row.label) : row.label;
    const model = models.get(id) ?? { id, label: label || id, description: null, efforts: [], defaultEffort: null, isDefault: false };
    if (effort && !model.efforts.includes(effort)) model.efforts = [...model.efforts, effort].sort((a, b) => EFFORT_ORDER.indexOf(a as Effort) - EFFORT_ORDER.indexOf(b as Effort));
    if (row.isDefault) model.isDefault = true;
    models.set(id, model);
  }
  return [...models.values()];
}

/** agy models prints selectable CLI IDs. Descriptive text and group headings are not choices. */
export function agyModelList(output: string): ModelOption[] {
  const rows = new Map<string, Row>();
  for (const raw of stripVTControlCharacters(output).split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s+/, "");
    const isDefault = /\(default\)|\[default\]/i.test(line);
    // agy 1.5: `<id><TAB><name>`.
    const tabbed = /^([a-z0-9][a-z0-9._/-]*)\t+(.*)$/.exec(line);
    if (tabbed) {
      const id = tabbed[1]!;
      rows.set(id, { id, label: tabbed[2]!.replace(/\s*[([]default[)\]]\s*/i, " ").trim() || id, isDefault });
      continue;
    }
    // Older CLIs print a name and its command-line ID, or ID-first rows.
    const embedded = line.match(/(?:--model(?:=|\s+)|\b[Ii][Dd]:\s*|\(\s*)([a-z0-9][a-z0-9._/-]*)(?:\s*\)|\s|$)/);
    const first = line.match(/^([a-z0-9][a-z0-9._/-]*)(?:\s{2,}|\s+[-–(]|$)/);
    const id = embedded?.[1] ?? first?.[1];
    if (!id || /^(?:model|id|models|default|name)$/.test(id)) continue;
    const label = embedded ? line.slice(0, embedded.index).trim().replace(/[-:(|\s]+$/, "") : line.slice(id.length).trim().replace(/^[-–(\s]+|[)\s]+$/g, "");
    rows.set(id, { id, label: label || id, isDefault });
  }
  return groupEfforts([...rows.values()]);
}

/**
 * An id that carries its level, as `agy models` prints it and as a person may have typed it in 0.6.3
 * (`gemini-4-neon-xhigh`), read as the model and the level the conversation's selectors take. Left as it is when the
 * id is a model of its own, or when its base does not offer that level.
 */
export function splitEffort(id: string, models: ModelOption[]): { model: string; effort: string | null } {
  if (models.some((model) => model.id === id)) return { model: id, effort: null };
  const match = ID_EFFORT.exec(id);
  const base = match && models.find((model) => model.id === match[1]);
  return base && base.efforts.includes(match![2]!) ? { model: base.id, effort: match![2]! } : { model: id, effort: null };
}
