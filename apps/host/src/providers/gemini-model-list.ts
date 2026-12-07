import { stripVTControlCharacters } from "node:util";
import type { ModelOption } from "@workbench/contracts";

/** agy models prints selectable CLI IDs. Descriptive text and group headings are not choices. */
export function agyModelList(output: string): ModelOption[] {
  const models = new Map<string, ModelOption>();
  for (const raw of stripVTControlCharacters(output).split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s+/, "");
    // Current CLI prints a name and its command-line ID. Older versions may print ID-first rows.
    const embedded = line.match(/(?:--model(?:=|\s+)|\b[Ii][Dd]:\s*|\(\s*)([a-z0-9][a-z0-9._/-]*)(?:\s*\)|\s|$)/);
    const first = line.match(/^([a-z0-9][a-z0-9._/-]*)(?:\s{2,}|\s+[-–(]|$)/);
    const id = embedded?.[1] ?? first?.[1];
    if (!id || /^(?:model|id|models|default|name)$/.test(id)) continue;
    const label = embedded ? line.slice(0, embedded.index).trim().replace(/[-:(|\s]+$/, "") : line.slice(id.length).trim().replace(/^[-–(\s]+|[)\s]+$/g, "");
    models.set(id, { id, label: label || id, description: null, efforts: [], defaultEffort: null, isDefault: /\(default\)|\[default\]/i.test(line) });
  }
  return [...models.values()];
}
