import { createElement } from "react";
import type { Components } from "react-markdown";
import { ObsidianMarkdown, obsidianUrlTransform } from "./obsidian.tsx";
import "./front-matter.css";

// 0.5.8 51g item 6: a note's YAML front matter (`---` … `---` at the very top) was handed to the Markdown renderer as text:
// the opening `---` became a rule and the closing `---` turned the lines above it into a SETEXT heading (CommonMark: a
// paragraph followed by a `---` line is an <h2>), so every note with properties — the kept talk note first — opened in the
// document viewer's 미리보기 under a large heading made of `title: … created: … source: …`. The viewer now takes the front
// matter off before rendering and shows it as what it is: the note's properties, verbatim, in a quiet block. The file is
// not changed; the 원문 view shows it as written.

/** The front matter of a Markdown text (without its fences) and the rest; `front` is null when there is none. */
export function splitFrontMatter(text: string): { front: string | null; body: string } {
  const start = text.startsWith("﻿") ? 1 : 0;
  const first = /^---[ \t]*\r?\n/.exec(text.slice(start));
  if (!first) return { front: null, body: text };
  const from = start + first[0].length;
  // The closing fence: `---` or `...` on a line of its own (YAML's document end), the first one after the opening.
  for (let at = from; ;) {
    const end = text.indexOf("\n", at);
    const line = (end < 0 ? text.slice(at) : text.slice(at, end)).replace(/\r$/, "");
    if (/^(?:---|\.\.\.)[ \t]*$/.test(line)) return { front: text.slice(from, at), body: end < 0 ? "" : text.slice(end + 1) };
    if (end < 0) return { front: null, body: text }; // never closed: not front matter, the text as it is
    at = end + 1;
  }
}

/** The document viewer's rendering of a Markdown note: its properties as written (if any), then the text. */
export function NotePreview({ text, components, sourceAction }: {
  text: string; components: Components; sourceAction?: (sessionId: string, itemId: string) => (() => void) | null;
}) {
  const { front, body } = splitFrontMatter(text);
  const source = /^workbench:\/\/session\/([^/#?\s]+)#([^#\s]+)$/;
  const Link = components.a;
  const links: Components["a"] = (props) => {
    const { href, children } = props;
    const match = source.exec(href ?? "");
    if (!match) {
      if (typeof Link === "string") {
        const { node: _markdownNode, ...attributes } = props;
        return createElement(Link, attributes);
      }
      return Link ? <Link {...props} /> : <a href={href}>{children}</a>;
    }
    let open: (() => void) | null = null;
    try { open = sourceAction?.(decodeURIComponent(match[1]!), decodeURIComponent(match[2]!)) ?? null; } catch { /* invalid saved source */ }
    return open ? <button type="button" className="link" onClick={open}>{children}</button> : <span>{children} (원문을 찾을 수 없음)</span>;
  };
  return (
    <>
      {front !== null && front.trim() ? (
        <section className="doc-front-matter" aria-label="속성" data-front-matter="">
          <pre>{front.replace(/\r\n/g, "\n").replace(/\n+$/, "")}</pre>
        </section>
      ) : null}
      <ObsidianMarkdown components={{ ...components, a: links }} urlTransform={(url) => source.test(url) ? url : obsidianUrlTransform(url)}>{body}</ObsidianMarkdown>
    </>
  );
}
