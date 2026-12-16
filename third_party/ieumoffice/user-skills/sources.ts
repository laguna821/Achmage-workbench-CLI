// Adapted from IeumOffice packages/ai-provider/src/user-skills/sources.ts @ bf5ebf92a6cfe792afffcadab7fd41c8ffb44c91.
// Apache-2.0; see ../LICENSE and ../NOTICE. Changes: explicit Node .ts and local package imports.
/**
 * Where the person's skills are read from, and the list of them. The Codex
 * home (`~/.codex`, where Codex keeps its sign-in) is never read: a source or
 * skill folder whose path or real place is inside it is skipped before it is
 * opened.
 */
import type { Dirent } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { skillEditorsOf } from '../agent-core/skill-editors.ts'
import { BUILTIN_SKILLS_MANIFEST } from './constants.ts'
import { isInsideDir, readUserSkillFolder } from './folder.ts'
import { isReservedUserSkillName } from './names.ts'
import { normalizeUserSkillSettings } from './states.ts'
import type {
  BuiltinSkillManifestEntry,
  BuiltinSkillRequirement,
  BuiltinSkillRuntime,
  UserSkill,
  UserSkillSourceDir,
} from './types.ts'

export interface UserSkillSourceOptions {
  homeDir: string
  /** the app's builtin skills folder; left out when not given */
  builtinDir?: string | undefined
  /** the app's own skills folder; `~/.ieumoffice/skills` when not given */
  appSkillsDir?: string | undefined
  /** the agent window's project folder; its skills are read only when given */
  projectRoot?: string | undefined
  /** what this run offers the builtins' `requires`; not given: everything is there */
  runtime?: BuiltinSkillRuntime | undefined
  /**
   * the `skills` value of the settings file: a replacement the person turned
   * off or hid does not push its fallbacks out
   */
  settings?: unknown
}

/** `~/.codex`: Codex's own folder, which holds its sign-in */
export function codexHomeDir(homeDir: string): string {
  return join(homeDir, '.codex')
}

/**
 * Whether a folder is the Codex home or inside it, by its path and by its real
 * place (a link or junction pointing there counts). Resolving a real place
 * opens no folder and reads no file.
 */
export async function isInsideCodexHome(path: string, homeDir: string): Promise<boolean> {
  const codexHome = codexHomeDir(homeDir)
  if (isInsideDir(path, codexHome)) return true
  const codexReal = await realpath(codexHome).catch(() => codexHome)
  if (isInsideDir(path, codexReal)) return true
  const real = await realpath(path).catch(() => undefined)
  return real !== undefined && (isInsideDir(real, codexHome) || isInsideDir(real, codexReal))
}

/** The app's own skills folder, the only one the app writes to */
export function appSkillsDirOf(homeDir: string): string {
  return join(homeDir, '.ieumoffice', 'skills')
}

/**
 * Installed Claude plugins with a `skills` folder, from Claude Code's list of
 * installed plugins, ordered by plugin name. Missing or unreadable list: none.
 */
async function pluginSources(homeDir: string): Promise<UserSkillSourceDir[]> {
  const sources: UserSkillSourceDir[] = []
  try {
    const installed = JSON.parse(
      await readFile(join(homeDir, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'),
    ) as { plugins?: Record<string, Array<{ installPath?: unknown }>> }
    for (const [plugin, installs] of Object.entries(installed.plugins ?? {})) {
      const path = Array.isArray(installs) ? installs.at(-1)?.installPath : undefined
      const name = plugin.split('@')[0]
      if (typeof path === 'string' && path && name) {
        sources.push({ source: 'plugin', dir: join(path, 'skills'), plugin: name })
      }
    }
  } catch {
    // no plugins installed, or a list this version cannot read: plugin skills are left out
  }
  const key = (entry: UserSkillSourceDir) => (entry.plugin ?? '').toLowerCase()
  return sources.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}

/**
 * The skill sources in list order: builtin, the app's own, Claude's, each
 * Claude plugin, the shared agents folder, then the project's `.claude/skills`
 * and `.agents/skills`. Nothing inside `~/.codex` is ever included.
 */
export async function userSkillSources(
  options: UserSkillSourceOptions,
): Promise<UserSkillSourceDir[]> {
  const home = options.homeDir
  const sources: UserSkillSourceDir[] = []
  if (options.builtinDir) sources.push({ source: 'builtin', dir: options.builtinDir })
  sources.push({ source: 'app', dir: options.appSkillsDir ?? appSkillsDirOf(home) })
  sources.push({ source: 'user', dir: join(home, '.claude', 'skills') })
  sources.push(...(await pluginSources(home)))
  sources.push({ source: 'codex', dir: join(home, '.agents', 'skills') })
  if (options.projectRoot) {
    sources.push({ source: 'project', dir: join(options.projectRoot, '.claude', 'skills') })
    sources.push({ source: 'project', dir: join(options.projectRoot, '.agents', 'skills') })
  }
  const kept: UserSkillSourceDir[] = []
  for (const entry of sources) {
    if (!(await isInsideCodexHome(entry.dir, home))) kept.push(entry)
  }
  return kept
}

/**
 * The builtin skills list (`builtin-skills.json`). Entries without a name are
 * dropped; a missing or malformed file gives an empty list.
 */
export async function readBuiltinSkillsManifest(
  builtinDir: string,
): Promise<BuiltinSkillManifestEntry[]> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(join(builtinDir, BUILTIN_SKILLS_MANIFEST), 'utf8'))
  } catch {
    return []
  }
  if (!Array.isArray(raw)) return []
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const entries: BuiltinSkillManifestEntry[] = []
  const requirements = (value: unknown): BuiltinSkillRequirement[] | undefined => {
    if (!Array.isArray(value)) return undefined
    const known = value.filter((item): item is BuiltinSkillRequirement => item === 'bundled-python')
    return known.length > 0 ? known : undefined
  }
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    if (typeof entry.name !== 'string' || !entry.name) continue
    entries.push({
      name: entry.name,
      source: text(entry.source),
      path: text(entry.path),
      commit: text(entry.commit),
      license: text(entry.license),
      agentOnly: entry.agentOnly === true,
      modified: entry.modified === true,
      ...optionalManifestFields(entry, requirements(entry.requires)),
    })
  }
  return entries
}

/** A path inside a skill folder, written with `/`, that cannot leave it */
function insideFolderPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value || value.includes('\\')) return undefined
  const parts = value.split('/')
  return parts.every((part) => part && part !== '.' && part !== '..') ? value : undefined
}

/** The manifest's optional fields, each only when its value is usable */
function optionalManifestFields(
  entry: Record<string, unknown>,
  requires: BuiltinSkillRequirement[] | undefined,
): Partial<BuiltinSkillManifestEntry> {
  const fields: Partial<BuiltinSkillManifestEntry> = {}
  const basicBody = insideFolderPath(entry.basicBody)
  if (basicBody) fields.basicBody = basicBody
  if (requires) fields.requires = requires
  if (typeof entry.fallbackFor === 'string' && entry.fallbackFor) {
    fields.fallbackFor = entry.fallbackFor
    const editors = skillEditorsOf(entry.fallbackInEditors)
    if (editors) fields.fallbackInEditors = editors
  }
  return fields
}

function requirementsMet(
  entry: BuiltinSkillManifestEntry | undefined,
  runtime: BuiltinSkillRuntime,
): boolean {
  return (entry?.requires ?? []).every((need) => need !== 'bundled-python' || runtime.bundledPython)
}

/**
 * The builtins this run offers, by the manifest: a builtin whose `requires`
 * this run lacks is left out; one that stands in for another (`fallbackFor`)
 * is left out while that other one stands (listed, readable, and neither
 * turned off nor hidden in `settings`), or with `fallbackInEditors` steps
 * aside only in those editors. Each builtin also takes its `basicBody`.
 * Other sources pass through unchanged. The replacement's own state is read
 * straight from the settings: a replacement never has a `fallbackFor` of its
 * own, so this needs no resolved list.
 */
export function applyBuiltinSkillManifest(
  skills: UserSkill[],
  manifest: readonly BuiltinSkillManifestEntry[],
  runtime: BuiltinSkillRuntime,
  settings?: unknown,
): UserSkill[] {
  const entryOf = (name: string) =>
    manifest.find((entry) => entry.name.toLowerCase() === name.toLowerCase())
  const offered = skills.filter(
    (skill) => skill.source !== 'builtin' || requirementsMet(entryOf(skill.name), runtime),
  )
  const saved = normalizeUserSkillSettings(settings)
  const hidden = new Set(saved.hiddenBuiltins.map((name) => name.toLowerCase()))
  const switchedOn = (skill: UserSkill) =>
    !hidden.has(skill.name.toLowerCase()) && saved.states[skill.id]?.enabled !== false
  const available = (name: string) =>
    !!entryOf(name) &&
    offered.some(
      (skill) =>
        skill.source === 'builtin' &&
        skill.name.toLowerCase() === name.toLowerCase() &&
        skill.unreadable === undefined &&
        switchedOn(skill),
    )
  const kept: UserSkill[] = []
  for (const skill of offered) {
    const entry = skill.source === 'builtin' ? entryOf(skill.name) : undefined
    if (!entry) {
      kept.push(skill)
      continue
    }
    const standsIn = !!entry.fallbackFor && available(entry.fallbackFor)
    if (standsIn && !entry.fallbackInEditors) continue
    kept.push({
      ...skill,
      ...(entry.basicBody ? { basicBody: entry.basicBody } : {}),
      ...(standsIn ? { stepsAsideIn: entry.fallbackInEditors } : {}),
    })
  }
  return kept
}

/** Child folders of a source (links to folders followed), sorted by name */
async function skillFolders(dir: string): Promise<string[]> {
  let entries: Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const names: string[] = []
  for (const entry of entries) {
    if (isReservedUserSkillName(entry.name)) continue
    // hidden folders are not skills: the install staging folder lives here a moment
    if (entry.name.startsWith('.')) continue
    if (entry.isDirectory()) {
      names.push(entry.name)
    } else if (entry.isSymbolicLink()) {
      const info = await stat(join(dir, entry.name)).catch(() => undefined)
      if (info?.isDirectory()) names.push(entry.name)
    }
  }
  const key = (name: string) => name.toLowerCase()
  return names.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}

export interface ReadUserSkillsOptions {
  homeDir: string
  /** builtin names only the agent window uses */
  agentOnlyNames?: ReadonlySet<string> | undefined
}

/**
 * Read the skills of the given sources, in source order. Within one source a
 * second skill with an identifier already seen is left out (so the project's
 * `.claude/skills` wins over its `.agents/skills`). Reserved names and folders
 * inside `~/.codex` never appear.
 */
export async function readUserSkillsFrom(
  sources: UserSkillSourceDir[],
  options: ReadUserSkillsOptions,
): Promise<UserSkill[]> {
  const skills: UserSkill[] = []
  const seen = new Set<string>()
  for (const source of sources) {
    // checked before the source folder is opened
    if (await isInsideCodexHome(source.dir, options.homeDir)) continue
    for (const folder of await skillFolders(source.dir)) {
      const dir = join(source.dir, folder)
      if (await isInsideCodexHome(dir, options.homeDir)) continue
      const skill = await readUserSkillFolder(dir, {
        source: source.source,
        plugin: source.plugin,
        agentOnlyNames: options.agentOnlyNames,
      })
      if (!skill) continue
      const key = skill.id.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      skills.push(skill)
    }
  }
  return skills
}

/** Every skill of every source the options name, with builtin flags read from the builtin list */
export async function listUserSkills(options: UserSkillSourceOptions): Promise<UserSkill[]> {
  const manifest = options.builtinDir ? await readBuiltinSkillsManifest(options.builtinDir) : []
  const skills = await readUserSkillsFrom(await userSkillSources(options), {
    homeDir: options.homeDir,
    agentOnlyNames: new Set(manifest.filter((entry) => entry.agentOnly).map((entry) => entry.name)),
  })
  return applyBuiltinSkillManifest(
    skills,
    manifest,
    options.runtime ?? { bundledPython: true },
    options.settings,
  )
}
