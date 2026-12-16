// Adapted from IeumOffice packages/ai-provider/src/user-skills/types.ts @ bf5ebf92a6cfe792afffcadab7fd41c8ffb44c91.
// Apache-2.0; see ../LICENSE and ../NOTICE. Changes: explicit Node .ts and local package imports.
import type { SkillEditorId, SkillEditorsChoice } from '../agent-core/skill-editors.ts'
import type { CraftSlug } from './constants.ts'

/**
 * Shapes of the person's skills: where one comes from, what was read from its
 * folder, and its on/off state.
 */

/**
 * Where a skill comes from. Stored in the settings file as the first part of
 * an identifier, so the values never change:
 * - `builtin`: shipped with the app
 * - `app`: `~/.ieumoffice/skills` (also the ones installed from GitHub)
 * - `user`: Claude's skill folder, `~/.claude/skills`
 * - `plugin`: the `skills` folder of an installed Claude plugin
 * - `codex`: the shared agents folder, `~/.agents/skills`
 * - `project`: the agent window's project folder; never stored
 */
export type UserSkillSource = 'builtin' | 'app' | 'user' | 'plugin' | 'codex' | 'project'

/** A folder whose child folders are skills */
export interface UserSkillSourceDir {
  source: UserSkillSource
  dir: string
  /** the plugin a plugin source came from */
  plugin?: string | undefined
}

/** Why a listed skill cannot be turned on */
export type UserSkillUnreadableReason = 'no-frontmatter' | 'bad-name' | 'too-large' | 'unreadable'

/** One skill folder as read from disk */
export interface UserSkill {
  /** `source:name`, `plugin:<plugin>:<name>` or `project:<name>` */
  id: string
  source: UserSkillSource
  plugin: string | undefined
  /** the front matter `name`; the folder name when that is missing or not allowed */
  name: string
  folderName: string
  /** the skill folder, absolute when the source was */
  dir: string
  /** `metadata.ieum-title`, else the name */
  title: string
  description: string
  /** `metadata.ieum-template` when it names a file under `assets/` */
  template: string | undefined
  templateExists: boolean
  hasScripts: boolean
  /** MCP servers named in SKILL.md: front matter `allowed-tools` and the body (spec 8) */
  mcpServers: string[]
  /** an app skill installed from GitHub (it has a source record) */
  github: boolean
  /** a builtin skill only the agent window uses */
  agentOnly: boolean
  /** `metadata.ieum-editors`, known ids only; undefined: every editor */
  fileEditors: SkillEditorId[] | undefined
  /** `metadata.ieum-craft`, validated craft slugs; undefined when absent */
  craft?: CraftSlug[] | undefined
  /** `metadata.ieum-example`, short 1-line example prompt; undefined when absent */
  example?: string | undefined
  /**
   * a builtin's manifest `basicBody`: the file inside the folder the basic AI
   * window reads in place of SKILL.md's body; undefined: SKILL.md
   */
  basicBody?: string | undefined
  /**
   * editors this builtin steps aside in for now (manifest `fallbackInEditors`
   * while the skill it stands in for is available); taken out of its editors
   */
  stepsAsideIn?: SkillEditorId[] | undefined
  files: number
  bytes: number
  unreadable: UserSkillUnreadableReason | undefined
}

/** When an enabled skill is used: whenever the AI sees fit, or only when the person calls it */
export type UserSkillInvoke = 'auto' | 'manual'

/** What the settings file keeps for one skill; only what the person changed */
export interface UserSkillStateSetting {
  enabled?: boolean
  invoke?: UserSkillInvoke
  /** where the skill is used, over what its file says (skills the person cannot edit) */
  editors?: SkillEditorsChoice
}

/** The `skills` value of the app settings file, after reading */
export interface UserSkillSettings {
  /** key: the skill identifier */
  states: Record<string, UserSkillStateSetting>
  /** builtin skill names the person hid */
  hiddenBuiltins: string[]
}

/** A skill with its on/off state worked out */
export interface ResolvedUserSkill extends UserSkill {
  enabled: boolean
  invoke: UserSkillInvoke
  /** a builtin skill the person hid; it is off */
  hidden: boolean
  /** the editors the skill is used in (the person's choice, else its file); undefined: every editor */
  editors: SkillEditorId[] | undefined
}

/** One entry of `builtin-skills.json` */
export interface BuiltinSkillManifestEntry {
  name: string
  /** where the skill was taken from, such as `owner/repo` */
  source: string
  /** the folder inside that repository */
  path: string
  commit: string
  license: string
  agentOnly: boolean
  /** the app changed the original text */
  modified: boolean
  /**
   * a file inside the skill folder (path with `/`) the basic AI window's
   * `use_skill` returns in place of SKILL.md's body; the agent window still
   * reads SKILL.md
   */
  basicBody?: string | undefined
  /** what the skill needs to be listed at all; unmet: left out of every list */
  requires?: BuiltinSkillRequirement[] | undefined
  /**
   * the builtin this one stands in for: while that one is available, this one
   * is left out of every list (or only of `fallbackInEditors` when given)
   */
  fallbackFor?: string | undefined
  /** with `fallbackFor`: step aside only in these editors, not everywhere */
  fallbackInEditors?: SkillEditorId[] | undefined
}

/** A requirement a builtin skill may name in the manifest's `requires` */
export type BuiltinSkillRequirement = 'bundled-python'

/** What this run of the app offers the builtin skills' `requires` */
export interface BuiltinSkillRuntime {
  /** the bundled Python passed its self-check this run */
  bundledPython: boolean
}
