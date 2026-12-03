import { useCallback, useEffect, useRef, useState } from "react";
import type { CardDecision, CardPassage, CardsList, PersonCard, Session } from "@workbench/contracts";
import type { Api } from "../api.ts";
import type { State } from "../state.ts";
import { errorLine, notThere, pcOnly } from "../team/team-api.ts";
import { cardsApi } from "./cards-api.ts";

// ONE read of the person's cards (GET /api/bots/cards) shared by every place that shows them — 지금, the project page's
// run card, a member's conversation — read again when `bots.changed` (or an expert's change) moves the counters in
// state. A card has one id everywhere: deciding it in one place settles it in the others. A decision made here is kept
// in this window at once; one made elsewhere (the messenger, another window) comes with the list (`decided`).

export type CardsStatus = "loading" | "ready" | "error" | "off" | "pc";

/** Every bots.changed and every experts change moves this (state.ts). */
export const cardsVersion = (pkm: Record<string, number>) => `${pkm.bots ?? 0}:${pkm.experts ?? 0}`;

type Entry = { version: string; promise: Promise<CardsList> };
let cache: Entry | null = null;
const listeners = new Set<() => void>();

/**
 * Every card this window has shown (by id), in short — its kind, names and choice labels: a card that leaves the list
 * can still be told settled, also after the window reloads (kept for the window's life in sessionStorage).
 */
const KNOWN_KEY = "workbench.cards.known";
const known = new Map<string, PersonCard>(readKnown());
/** Decisions made in this window (the answer of the decide route), by card id. */
const mine = new Map<string, CardDecision>();
/** What a place learned after deciding (what 「범위에 추가」 put in), by card id. */
const extras = new Map<string, string[]>();

function readKnown(): [string, PersonCard][] {
  try { return (JSON.parse(sessionStorage.getItem(KNOWN_KEY) ?? "[]") as PersonCard[]).map((card) => [card.id, card]); } catch { return []; }
}
const short = (card: PersonCard): PersonCard => ({ ...card, done: "", stopped: "", kept: "", judgement: "", prevents: "", basis: { request: null, places: [], rule: null, documents: [], counts: [], lines: [] }, choices: card.choices.map((choice) => ({ ...choice, effect: "" })) });

function remember(list: CardsList) {
  for (const card of list.cards ?? []) { known.delete(card.id); known.set(card.id, card); }
  while (known.size > 200) known.delete(known.keys().next().value!);
  try { sessionStorage.setItem(KNOWN_KEY, JSON.stringify([...known.values()].map(short))); } catch { /* this view only */ }
}

/** Forget what was read (tests; after a decision so every place reads the list again). */
export function forgetCardReads(all = false) {
  cache = null;
  if (all) { known.clear(); mine.clear(); extras.clear(); try { sessionStorage.removeItem(KNOWN_KEY); } catch { /* none */ } }
}

/** A decision made here: kept, and every mounted place reads the list again. */
export function recordDecision(decision: CardDecision, extra: string[] = []) {
  mine.set(decision.cardId, decision);
  if (extra.length) extras.set(decision.cardId, extra);
  cache = null;
  for (const listener of [...listeners]) listener();
}

/** The newest decision on a card: made here, or listed by the gateway. */
export function decisionFor(cardId: string, list: CardsList | null): CardDecision | null {
  const listed = list?.decided?.filter((entry) => entry.cardId === cardId).sort((a, b) => b.at - a.at)[0] ?? null;
  const here = mine.get(cardId) ?? null;
  if (!listed) return here;
  if (!here) return listed;
  return listed.at >= here.at ? listed : here;
}

export const extraFor = (cardId: string) => extras.get(cardId) ?? [];

export const knownCard = (cardId: string) => known.get(cardId) ?? null;

export function useCards(api: Api | null, version: string) {
  const [value, setValue] = useState<{ data: CardsList | null; status: CardsStatus; error: string | null }>({ data: null, status: "loading", error: null });
  const [bump, setBump] = useState(0);
  useEffect(() => {
    const listener = () => setBump((current) => current + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  useEffect(() => {
    if (!api) return;
    // 0.5.8 54c: a paired phone reads the same list, cut by the gateway to its projects (HC-26).
    if (typeof (api as Partial<Api>).request !== "function") { setValue({ data: null, status: "off", error: null }); return; }
    let live = true;
    const key = `${version}#${bump}`;
    if (!cache || cache.version !== key) {
      const promise = cardsApi(api).list().then((list) => { remember(list); return list; });
      cache = { version: key, promise };
      promise.catch(() => { if (cache?.promise === promise) cache = null; });
    }
    cache.promise.then(
      (data) => { if (live) setValue({ data, status: "ready", error: null }); },
      (error) => { if (live) setValue((current) => ({ data: current.data, status: notThere(error) ? "off" : pcOnly(error) ? "pc" : "error", error: errorLine(error, "기다리는 것을 읽지 못했습니다.") })); },
    );
    return () => { live = false; };
  }, [api, version, bump]);
  const reload = useCallback(() => { cache = null; setBump((current) => current + 1); }, []);
  return { ...value, reload };
}

/** A card that was shown and is no longer open, with the decision that settled it. */
export type Settled = { card: PersonCard; decision: CardDecision };

/**
 * The cards that were open in THIS place and have been decided since (here or elsewhere): they stay, folded to the one
 * line of what was decided, while the place is open (the list moves on at once; the person should see what happened).
 * `always`: also cards decided before this place was opened (a member's conversation keeps its record of the day).
 */
export function useSettled(list: CardsList | null, open: PersonCard[], always: (card: PersonCard) => boolean = () => false): Settled[] {
  const shown = useRef(new Set<string>());
  for (const card of open) shown.current.add(card.id);
  if (!list) return [];
  const openIds = new Set(open.map((card) => card.id));
  const ids = new Set<string>([...shown.current, ...(list.decided ?? []).map((entry) => entry.cardId), ...mine.keys()]);
  const out: Settled[] = [];
  for (const cardId of ids) {
    if (openIds.has(cardId)) continue;
    const card = known.get(cardId);
    if (!card) continue;
    if (!shown.current.has(cardId) && !always(card)) continue;
    const decision = decisionFor(cardId, list);
    if (decision) out.push({ card, decision });
  }
  return out.sort((a, b) => a.decision.at - b.decision.at);
}

/**
 * Opens a conversation the gateway just made (a creator called back) once this window knows it: the answer can arrive
 * before the event that adds the conversation to state (the same wait as App's openWhenKnown, bounded at 5 s).
 */
export function useOpenWhenKnown(state: State, open: ((session: Session) => void) | undefined) {
  const latest = useRef(state);
  latest.current = state;
  return useCallback((session: Session) => {
    if (!open) return;
    const started = Date.now();
    const attempt = () => {
      const now = latest.current;
      if ((now.works[session.workId] && now.sessions[session.id]) || Date.now() - started > 5_000) { open(now.sessions[session.id] ?? session); return; }
      window.setTimeout(attempt, 50);
    };
    attempt();
  }, [open]);
}

/** The passages of a run or a step (quiet rows). */
export const passagesOf = (list: CardsList | null, match: (passage: CardPassage) => boolean) => (list?.passages ?? []).filter(match);
