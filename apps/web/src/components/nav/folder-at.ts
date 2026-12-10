import type { Folder, Work } from "@workbench/contracts";

/**
 * The folder a right-click on the empty space of the list of projects is in (0.6.2 A2: its 새로 만들기 menu then makes
 * the new project there). Level 1 is one flat list, so the nearest row at or above the pointer tells: an open folder's
 * own row (an empty one too) or a project in a folder — that folder; a folded folder's row — the folder holding it;
 * anything else — the top level (null). Undefined off the folders' list: above it, or below it past another section
 * (태그, 저장한 보기).
 */
export function folderAtPoint(scroll: Element, y: number, folders: Record<string, Folder>, works: Record<string, Work>): string | null | undefined {
  const section = scroll.querySelector(".nav-projects");
  if (!section) return undefined;
  const box = section.getBoundingClientRect();
  if (y < box.top) return undefined;
  if (y > box.bottom) for (let next = section.nextElementSibling; next; next = next.nextElementSibling) if (next.getBoundingClientRect().top <= y) return undefined;
  let found: HTMLElement | null = null;
  for (const row of section.querySelectorAll<HTMLElement>(".nav-tree [data-row-id]")) {
    if (row.getBoundingClientRect().top > y) break;
    found = row;
  }
  if (!found) return undefined;
  const id = found.dataset.rowId ?? "";
  const folder = folders[id];
  if (folder) return found.classList.contains("open") ? id : folder.parentId && folders[folder.parentId] ? folder.parentId : null;
  const work = works[id];
  return work?.folderId && folders[work.folderId] ? work.folderId : null;
}
