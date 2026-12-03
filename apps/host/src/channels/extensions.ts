import type { ChannelExtension } from "./core.ts";

// The core takes one module (ChannelCore.use). 0.5.7 D2 adds a second beside the credential store's (the proposals in
// the messenger, bots/offer-service.ts) without changing how the core calls a module: the two are joined here and
// answer in turn. The first keeps what only one module can own (a line of the chat, a diverted secret, the menu's
// 비밀 보관함, the one-line "what is still awaited"); both are told of words, closing and opening gates and pairing;
// a press of a button kind the core does not know goes to the first, then to the second.

export function joinExtensions(first: ChannelExtension, second: ChannelExtension): ChannelExtension {
  return {
    attach(reach) { first.attach(reach); second.attach(reach); },
    ...(first.message || second.message ? {
      message: async (adapter, binding, event, reply) => Boolean((await first.message?.(adapter, binding, event, reply)) || (await second.message?.(adapter, binding, event, reply))),
    } : {}),
    command: async (binding, word, how) => { await first.command?.(binding, word, how); await second.command?.(binding, word, how); },
    awaiting: (binding, word) => first.awaiting?.(binding, word) ?? second.awaiting?.(binding, word) ?? null,
    gateClosed: (binding) => { first.gateClosed?.(binding); second.gateClosed?.(binding); },
    button: async (adapter, binding, event, row) => Boolean((await first.button?.(adapter, binding, event, row)) || (await second.button?.(adapter, binding, event, row))),
    ...(first.secret ? { secret: first.secret.bind(first) } : second.secret ? { secret: second.secret.bind(second) } : {}),
    reopened: async (binding) => { await first.reopened?.(binding); await second.reopened?.(binding); },
    paired: async (binding) => { await first.paired?.(binding); await second.paired?.(binding); },
    ...(first.vault ? { vault: first.vault.bind(first) } : {}),
    // 0.5.8 51c (the mobile command module): a module's own places, lines said in them, the Home tab, a conversation's place.
    ...(first.placeOf || second.placeOf ? { placeOf: (chat) => first.placeOf?.(chat) ?? second.placeOf?.(chat) ?? null } : {}),
    ...(first.placed || second.placed ? {
      placed: async (adapter, binding, event, reply) => Boolean((await first.placed?.(adapter, binding, event, reply)) || (await second.placed?.(adapter, binding, event, reply))),
    } : {}),
    ...(first.home || second.home ? { home: async (adapter, binding) => { await first.home?.(adapter, binding); await second.home?.(adapter, binding); } } : {}),
    ...(first.stopIn || second.stopIn ? { stopIn: async (adapter, binding, event) => (await first.stopIn?.(adapter, binding, event)) ?? (await second.stopIn?.(adapter, binding, event)) ?? null } : {}),
    ...(first.pressedBefore || second.pressedBefore ? { pressedBefore: async (adapter, binding, event, row) => Boolean((await first.pressedBefore?.(adapter, binding, event, row)) || (await second.pressedBefore?.(adapter, binding, event, row))) } : {}),
    ...(first.placeFor || second.placeFor ? { placeFor: (binding, sessionId) => first.placeFor?.(binding, sessionId) ?? second.placeFor?.(binding, sessionId) ?? null } : {}),
    ...(first.answerPlace || second.answerPlace ? { answerPlace: (binding, sessionId, requestId) => first.answerPlace?.(binding, sessionId, requestId) ?? second.answerPlace?.(binding, sessionId, requestId) ?? null } : {}),
  };
}

/** 0.5.8 51c: any number of modules, joined in order (the first keeps what only one can own). */
export function joinAll(list: ChannelExtension[]): ChannelExtension | null {
  return list.length ? list.reduce((joined, next) => joinExtensions(joined, next)) : null;
}
