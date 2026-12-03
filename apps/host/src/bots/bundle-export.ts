import { createHash } from "node:crypto";
import {
  BUNDLE_DATA, BUNDLE_EXPERT_ROLE, BUNDLE_FORMAT, BUNDLE_KIND_LABEL, BUNDLE_MAIN, BUNDLE_MANIFEST, BUNDLE_VERSION, EXPERT_FIELD_PLACE, REVISION_FIELD_PLACE, ROLE_FIELD_PLACE,
  type BundleData, type BundleExpert, type BundleManifest, type BundlePart, type BundleRole, type BundleStep, type BundleTeam, type ExpertStarter, type ExportBlock, type ExportPart,
  type ExportShown, type LeftOut, type ProposalRevision, type Provider, type StepTool, type TalkFrequency,
} from "@workbench/contracts";
import { renderExpertMain, renderExpertRole, renderRoleNote, renderTeamMain, roleNotePath } from "./bundle-text.ts";
import { writeZip } from "./bundle-zip.ts";
import { LINE_BREAKERS, withoutHidden } from "./text-guard.ts";

// 건네기, the giving side (0.5.8 unit 55b, E2). A bundle is built from an ALLOW-LIST: the functions below copy the listed
// fields one by one from the approved plan revision (or the expert's record); nothing else is read into it, so a field a
// contract gains later never goes out until it is listed (contracts/handon.ts `*_FIELD_PLACE` makes the typecheck fail
// until it is placed). Every text that goes out passes three checks, each naming the place it found something:
//   paths     absolute and home paths inside the project folder become project-relative (`./자료/a.md`); any other
//             is cut out (〔빠진 경로〕) and NAMED in the summary's "left out" list;
//   secrets   the scrubber the messenger path uses (stored values of the 비밀 보관함 in every form, token shapes): a hit
//             BLOCKS the export, naming the place — it is never silently cut, the person changes the text;
//   person    an e-mail address or this machine's user name the person typed into an exported field goes, and the
//             summary shows it ("보여 줄 것").
// Hidden and control characters are taken out of every text (an import would refuse them).

export type ExportContext = {
  /** The project's folder (a team): paths inside it become relative. Null: no path can be made relative. */
  projectRoot: string | null;
  home: string;
  /** This machine's user name (looked for as a word; shown when found). */
  user: string | null;
  scrub: (text: string) => string;
};

export type Built = { data: BundleData; leftOut: LeftOut[]; shown: ExportShown[]; blocked: ExportBlock[] };

export const CUT_PATH = "〔빠진 경로〕";
const PATH_QUOTES = /"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`|“([^”\n]+)”|‘([^’\n]+)’|「([^」\n]+)」|\(([^()\n]+)\)/gu;
const CONTROLS_BUT_NEWLINE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// A path ANYWHERE in a text (review M2): where it ends — a space, a quote of any kind, a bracket, `*` (Markdown emphasis),
// `,` `;` — is the same for every form.
const END = String.raw`[^\s"'\`<>()\[\]{}「」『』“”‘’«»,;*]*`;
// The ASCII characters a relative path or a URL is made of: an absolute path never starts right after one of them
// (so `자료/결과.md` and `https://x.org/a` are not paths of this machine).
const PATH = new RegExp([
  // home and environment forms: ~/… ~\… $HOME ${HOME} %USERPROFILE% %HOMEPATH% %APPDATA% %LOCALAPPDATA% %ONEDRIVE%
  String.raw`(?:~(?=[\\/])|\$\{?HOME\}?|%(?:USERPROFILE|HOMEPATH|HOMEDRIVE|APPDATA|LOCALAPPDATA|ONEDRIVE)%)${END}`,
  // a drive (C:\… or C:/…), after anything but an ASCII letter or digit
  String.raw`(?<![A-Za-z0-9])[A-Za-z]:[\\/]${END}`,
  // UNC \\server\share
  String.raw`\\\\[^\s\\/"'<>]+[\\/]${END}`,
  // file://…
  String.raw`file:\/\/${END}`,
  // a system's top folders after ANY character but a path's own (Hangul, -, (, = …)
  String.raw`(?<![A-Za-z0-9._~%:/\\-])\/(?:home|Users|root|mnt|media|srv|etc|var|opt|tmp|usr|private|Volumes|run|proc|sys|boot|snap|nix|Library|Applications|System|data)(?=[\\/]|\b)${END}`,
  // any other absolute path that starts a word (after a space, start, a quote, a bracket, *, -, =, :)
  String.raw`(?<=^|[\s"'\`<>()\[\]{}「」『』“”‘’«»,;*=:\-])\/(?=[^\s/])${END}`,
].join("|"), "g");
const LABEL = /\[(?:봇 토큰|Slack 토큰|개인 키|인증 값|API 키|비밀 키|GitHub 토큰|비밀번호|파일 주소)\]/g;

/** One export pass: the texts it cleans, and what it found where. */
export class ExportPass {
  readonly leftOut: LeftOut[] = [];
  readonly shown: ExportShown[] = [];
  readonly blocked: ExportBlock[] = [];
  private readonly ctx: ExportContext;
  constructor(ctx: ExportContext) { this.ctx = ctx; }

  private root(): string | null {
    const root = this.ctx.projectRoot?.replace(/\\/g, "/").replace(/\/+$/, "");
    return root || null;
  }

  /** A path made project-relative, or null when it cannot be. */
  relative(raw: string): string | null {
    const home = this.ctx.home.replace(/\\/g, "/").replace(/\/+$/, "");
    let path = raw.replace(/^file:\/\//, "").replace(/\\/g, "/").replace(/[.:;!?]+$/, "")
      .replace(/^(?:~|\$\{?HOME\}?|%(?:USERPROFILE|HOMEPATH)%)(?=\/|$)/, home);
    const root = this.root();
    if (!root) return null;
    if (path === root) return ".";
    if (path.startsWith(`${root}/`)) {
      const rest = path.slice(root.length + 1);
      if (rest.split("/").includes("..")) return null;
      return `./${rest}`;
    }
    return null;
  }

  /** A text as it goes out (see the header); `multiline` keeps new lines and tabs (a role note). */
  text(value: string, where: string, multiline = false): string {
    // L4 (review): hidden characters REMOVED (the shared normaliser), not turned into spaces, before anything is scanned.
    let text = withoutHidden(value).replace(CONTROLS_BUT_NEWLINE, multiline ? "" : " ");
    if (!multiline) text = text.replace(LINE_BREAKERS, " ").replace(/[\n\t]+/g, " ");
    const replacePath = (path: string): string => {
      const trail = /[.:;!?]+$/.exec(path)?.[0] ?? "";
      const made = this.relative(path);
      if (made) return `${made}${trail}`;
      this.leftOut.push({ what: `${where}의 경로 「${path.replace(/[.:;!?]+$/, "")}」`, why: "이 PC의 경로라 뺐습니다(프로젝트 폴더 기준으로 바꿀 수 없음)" });
      return `${CUT_PATH}${trail}`;
    };
    // A quoted file name is a complete path even when a directory or file name contains spaces.
    text = text.replace(PATH_QUOTES, (whole: string) => {
      const inside = whole.slice(1, -1);
      const start = new RegExp(PATH.source, "i").exec(inside);
      if (start?.index !== 0 || !inside.includes(" ")) return whole;
      return whole.slice(0, 1) + replacePath(inside) + whole.slice(-1);
    });
    // In plain text the configured roots are known exactly, including spaces. Keep the longest match first.
    const roots = [this.ctx.projectRoot, this.ctx.home].filter((root): root is string => !!root && /\s/u.test(root)).sort((a, b) => b.length - a.length);
    for (const root of roots) {
      const literal = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = new RegExp(literal + "(?=[/\\\\]|$)" + END, "g");
      text = text.replace(pattern, replacePath);
    }
    text = text.replace(PATH, replacePath);
    const scrubbed = this.ctx.scrub(text);
    if (scrubbed !== text) {
      const labels = [...new Set((scrubbed.match(LABEL) ?? []).filter((label) => !text.includes(label)))];
      this.blocked.push({ where, what: labels.length ? `${labels.join(", ")} 모양의 글자` : "저장한 비밀 값과 같은 글자" });
    }
    for (const email of new Set(text.match(EMAIL) ?? [])) this.shown.push({ what: `메일 주소 ${email}`, where });
    const user = this.ctx.user;
    if (user && user.length >= 3 && new RegExp(`(^|[^A-Za-z0-9_])${user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`, "i").test(text)) this.shown.push({ what: `이 PC의 사용자 이름 「${user}」`, where });
    return text;
  }

  texts(values: string[], where: (index: number) => string): string[] { return values.map((value, index) => this.text(value, where(index))); }
}

const copyTool = (tool: StepTool | undefined, pass: ExportPass, where: string): StepTool | undefined => {
  if (!tool) return undefined;
  if (tool.kind === "converter") return { kind: "converter", name: pass.text(tool.name, where) };
  if (tool.kind === "command") return { kind: "command", line: pass.text(tool.line, where) };
  return { kind: "none" };
};

/** A team bundle's data from the approved revision: the allow-listed fields only (TEAM_EXPORT_FIELDS and the role / step lists). */
export function teamFromRevision(revision: ProposalRevision, ctx: ExportContext): Built {
  const pass = new ExportPass(ctx);
  const roles: BundleRole[] = revision.roles.map((role) => {
    const at = `역할 「${role.name}」`;
    if (role.profileId) pass.leftOut.push({ what: `${at}의 역할 프로필 연결`, why: ROLE_FIELD_PLACE.profileId as string });
    if (role.expertId) pass.leftOut.push({ what: `${at}에 빌려 온 전문가`, why: ROLE_FIELD_PLACE.expertId as string });
    return {
      name: pass.text(role.name, `${at}의 이름`), provider: role.provider,
      duty: pass.text(role.duty, `${at} · 맡은 책임`), reads: pass.text(role.reads, `${at} · 읽을 자료`), leaves: pass.text(role.leaves, `${at} · 남길 결과`),
      when: pass.text(role.when, `${at} · 일하는 때`), humanDecides: pass.text(role.humanDecides, `${at} · 사람이 판단할 부분`), linksTo: pass.text(role.linksTo, `${at} · 다른 역할과의 연결`),
      skills: role.skills.map((skill) => pass.text(skill.name, `${at} · 스킬 이름`)),
      ...(role.skillWhy ? { skillWhy: pass.text(role.skillWhy, `${at} · 스킬을 고른 까닭`) } : {}),
    };
  });
  const steps: BundleStep[] = revision.steps.map((step) => {
    const at = `${step.seq}단계`;
    const tool = copyTool(step.tool, pass, `${at} · 도구`);
    return {
      seq: step.seq, role: pass.text(step.role, `${at} · 역할`), kind: step.kind, instruction: pass.text(step.instruction, `${at} · 할 일`),
      handsOver: pass.texts(step.handsOver, () => `${at} · 넘길 것`),
      ...(step.nature ? { nature: step.nature } : {}), ...(step.why ? { why: pass.text(step.why, `${at} · 왜 있는가`) } : {}),
      ...(tool ? { tool } : {}), ...(step.resultForm ? { resultForm: step.resultForm } : {}), ...(step.stance ? { stance: step.stance } : {}),
    };
  });
  const criteriaOpen = (revision.criteriaOpen ?? []).flatMap((entry) => {
    const open = pass.text(entry.open, `완료 기준 ${entry.n} · 열어 볼 것`);
    return open.includes("〔빠진 경로〕") ? [] : [{ n: entry.n, open }];
  });
  const team: BundleTeam = {
    title: pass.text(revision.title, "제목"), why: pass.text(revision.why, "왜 하는가"), goal: pass.text(revision.goal, "목표"),
    ...(revision.goalAsResult ? { goalAsResult: pass.text(revision.goalAsResult, "목표(결과로)") } : {}),
    ...(revision.use ? { use: revision.use } : {}),
    doneCriteria: pass.texts(revision.doneCriteria, (index) => `완료 기준 ${index + 1}`),
    ...(criteriaOpen.length ? { criteriaOpen } : {}),
    roles, steps,
    ...(revision.removed?.length ? { removed: revision.removed.map((entry, index) => ({ what: pass.text(entry.what, `없앤 것 ${index + 1}`), how: entry.how, why: pass.text(entry.why, `없앤 것 ${index + 1} · 까닭`), ...(entry.into ? { into: pass.text(entry.into, `없앤 것 ${index + 1} · 합친 곳`) } : {}) })) } : {}),
    ...(revision.way ? { way: { rung: revision.way.rung, why: pass.text(revision.way.why, "고른 길"), ...(revision.way.notCheaper ? { notCheaper: pass.text(revision.way.notCheaper, "고른 길 · 더 싼 길이 안 되는 까닭") } : {}), ...(revision.way.instead ? { instead: pass.text(revision.way.instead, "고른 길 · 팀 없이") } : {}) } } : {}),
  };
  // The fields of the revision that hold something and are not exported: named with their reason.
  const present = (key: keyof ProposalRevision) => {
    const value = revision[key];
    return value !== undefined && value !== null && !(Array.isArray(value) && !value.length) && !(typeof value === "object" && !Array.isArray(value) && !Object.keys(value).length) && value !== "";
  };
  for (const [key, place] of Object.entries(REVISION_FIELD_PLACE) as [keyof ProposalRevision, true | string][]) {
    if (place === true || !present(key) || ["hash", "at", "by", "kind", "targetWorkId", "expert"].includes(key)) continue;
    pass.leftOut.push({ what: FIELD_WORD[key] ?? key, why: place });
  }
  return { data: { kind: "team", team }, leftOut: pass.leftOut, shown: pass.shown, blocked: pass.blocked };
}

const FIELD_WORD: Partial<Record<keyof ProposalRevision, string>> = {
  understanding: "제가 이해한 것", properties: "프로젝트 속성", grant: "허락 범위", readiness: "실행 준비 상태", openQuestions: "정할 것과 그 답", today: "지금은 이렇게 한다",
};

export type ExpertSource = { name: string; keeps: string; role: string; provider: Provider | null; skills: string[]; starter: ExpertStarter | null; talkFrequency: TalkFrequency | null;
  /** What the expert has that does not go (counts, for the summary). */
  has: { missions: number; memoryLines: number; talks: number; model: boolean } };

/** An expert bundle's data: EXPERT_EXPORT_FIELDS only — its memory, talks, missions and desk never. */
export function expertFrom(source: ExpertSource, ctx: ExportContext): Built {
  const pass = new ExportPass(ctx);
  const expert: BundleExpert = {
    name: pass.text(source.name, "이름"), keeps: pass.text(source.keeps, "맡는 일"), role: pass.text(source.role, "역할 노트", true), provider: source.provider,
    skills: source.skills.map((skill) => pass.text(skill, "스킬 이름")), starter: source.starter, talkFrequency: source.talkFrequency,
  };
  if (source.has.missions) pass.leftOut.push({ what: `상시 임무 ${source.has.missions}개`, why: EXPERT_FIELD_PLACE.missions as string });
  if (source.has.model) pass.leftOut.push({ what: "엔진의 모델 · 생각 깊이 설정", why: EXPERT_FIELD_PLACE.model as string });
  if (source.has.memoryLines) pass.leftOut.push({ what: `기억 ${source.has.memoryLines}줄`, why: "보내는 사람의 일이지 방법이 아닙니다" });
  if (source.has.talks) pass.leftOut.push({ what: `커피챗 · 줄거리 ${source.has.talks}개`, why: "보내는 사람의 일이지 방법이 아닙니다" });
  return { data: { kind: "expert", expert }, leftOut: pass.leftOut, shown: pass.shown, blocked: pass.blocked };
}

const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** The parts of a bundle (Markdown first, then the role notes, the data, the manifest) — the same for export and the import check. */
export function bundleParts(data: BundleData): { path: string; kind: BundlePart["kind"]; label: string; text: string }[] {
  const parts: { path: string; kind: BundlePart["kind"]; label: string; text: string }[] = [];
  if (data.kind === "team") {
    parts.push({ path: BUNDLE_MAIN, kind: "main", label: "읽어 보기 — 이 팀의 방법 전부(Markdown)", text: renderTeamMain(data.team) });
    data.team.roles.forEach((role, index) => parts.push({ path: roleNotePath(index), kind: "role_note", label: `역할 노트 「${role.name}」`, text: renderRoleNote(role, data.team.title) }));
  } else {
    parts.push({ path: BUNDLE_MAIN, kind: "main", label: "읽어 보기 — 이 전문가의 방법(Markdown)", text: renderExpertMain(data.expert) });
    parts.push({ path: BUNDLE_EXPERT_ROLE, kind: "role_note", label: `역할 노트 「${data.expert.name}」`, text: renderExpertRole(data.expert) });
  }
  parts.push({ path: BUNDLE_DATA, kind: "data", label: "Workbench가 읽는 자료(JSON — 위 글과 같은 내용)", text: `${JSON.stringify(data, null, 2)}\n` });
  return parts;
}

export type Assembled = { bytes: Buffer; sha256: string; parts: ExportPart[]; contents: string[]; manifest: BundleManifest; fileName: string };

/** The one file: every part, then the manifest with each part's size and sha256. Same data → the same bytes. */
export function assemble(data: BundleData): Assembled {
  const parts = bundleParts(data).map((part) => ({ ...part, data: Buffer.from(part.text, "utf8") }));
  const title = data.kind === "team" ? data.team.title : data.expert.name;
  const manifest: BundleManifest = { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, kind: data.kind, title, parts: parts.map((part) => ({ path: part.path, kind: part.kind, bytes: part.data.length, sha256: sha(part.data) })) };
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const bytes = writeZip([...parts.map((part) => ({ name: part.path, data: part.data })), { name: BUNDLE_MANIFEST, data: manifestBytes }]);
  return {
    bytes, sha256: sha(bytes), manifest,
    parts: [...parts.map((part) => ({ path: part.path, label: part.label, bytes: part.data.length })), { path: BUNDLE_MANIFEST, label: "목록(형식 판, 각 부분의 크기와 해시)", bytes: manifestBytes.length }],
    contents: [...parts.map((part) => part.text), manifestBytes.toString("utf8")],
    fileName: fileNameOf(title, data.kind),
  };
}

/** A file name a person recognises: the title (no characters a file system refuses) and what it is. */
export function fileNameOf(title: string, kind: BundleData["kind"]): string {
  const safe = title.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "건네기";
  return `${safe} · ${BUNDLE_KIND_LABEL[kind]}.zip`;
}
