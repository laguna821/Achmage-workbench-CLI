// 0.6.4: 전체 접근 is the default access for every engine (packages/contracts `DEFAULT_ACCESS`). Until then a
// conversation nobody chose an access for fell back to 자동, and a pick of 자동 was remembered per engine as that
// engine's default. The move below runs once per profile, at the gateway's start, on the `ui.prefs` row:
// a remembered 자동 is dropped (the engine then follows the new default), a remembered 묻기 or 전체 접근 stays —
// someone who chose to be asked is still asked — and a profile that existed before is told once on screen.

export const ACCESS_DEFAULT_VERSION = 1;
/** The version whose notice the screen shows once (`prefs.accessNotice`); the screen clears it when it is closed. */
export const ACCESS_NOTICE = "0.6.4";

export function migrateAccessDefault(prefs: Record<string, unknown>, options: { firstRun?: boolean } = {}): { prefs: Record<string, unknown>; changed: boolean } {
  if (prefs.accessDefaultVersion === ACCESS_DEFAULT_VERSION) return { prefs, changed: false };
  const next: Record<string, unknown> = { ...prefs };
  const access = prefs.access;
  if (access && typeof access === "object" && !Array.isArray(access)) {
    next.access = Object.fromEntries(Object.entries(access as Record<string, unknown>).filter(([, mode]) => mode !== "auto"));
  }
  next.accessDefaultVersion = ACCESS_DEFAULT_VERSION;
  if (!options.firstRun) next.accessNotice = ACCESS_NOTICE;
  return { prefs: next, changed: true };
}
