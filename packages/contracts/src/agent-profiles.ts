import type { AccessMode, Provider } from "./index.ts";

export type AgentProfileInput = {
  name: string; provider: Provider | null; model: string | null; effort: string | null;
  access: AccessMode | null; instructions: string;
};
export type AgentProfile = AgentProfileInput & { id: string; revision: number; updatedAt: number;
  /** 0.5.7 B4: a profile made for one project team's member from the plan's role text; kept apart from the ordinary role list. */
  teamId?: string };
/** Captured at request admission, never changed by subsequent profile edits. */
export type RunSettings = {
  provider: Provider; model: string | null; effort: string | null; access: AccessMode;
  instructions: string; profileId: string | null; profileRevision: number | null; profileName: string | null;
  /** 0.5.7: the expert whose role and memory `instructions` carry, and the memory revision the request was admitted with. */
  expertId?: string; memoryRevision?: number;
};
export type SubmitCommand = {
  commandId: string; hostId: string; workspaceId: string; sessionId: string;
  text: string; mode?: "auto" | "queue" | "steer"; profileId?: string | null;
};
