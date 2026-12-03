import { useEffect, useState } from "react";
import { deviceCommand, PHONE_WORDS, phonePermission, type DevicePermission, type MessengerCommand, type PhoneRouteAction } from "@workbench/contracts";
import type { Api } from "../api.ts";

// 0.5.8 54c — how much the phone screen may decide: what the person allowed this device when pairing it (its own
// permissions; the same three levels as the messengers' command setting, packages/contracts/src/phone.ts). The screen only
// offers what the gateway will take — the gateway decides it again (devices/scope.ts) and is the one that counts.

export type PhoneCommand = {
  /** A paired device (the PC itself: false — everything, as before). */
  phone: boolean;
  level: MessengerCommand;
  /** Whether this device may do a route's action (a card's choice by its id). */
  may: (action: Exclude<PhoneRouteAction, "read">, choiceId?: string | null) => boolean;
  /** The line beside what it may not do. */
  why: string;
};

export const PC_COMMAND: PhoneCommand = { phone: false, level: "all", may: () => true, why: "" };

export function commandOf(permissions: readonly DevicePermission[] | null): PhoneCommand {
  if (!permissions) return PC_COMMAND;
  return { phone: true, level: deviceCommand(permissions), may: (action, choiceId) => phonePermission(action, permissions, choiceId ?? null) !== null, why: PHONE_WORDS.notAtThisLevel };
}

/** Until the device's permissions are read, nothing is offered as allowed (a press would only be refused). */
const READING: PhoneCommand = { phone: true, level: "off", may: () => false, why: "이 휴대폰에 허용한 것을 읽는 중입니다." };
const asked = new WeakMap<object, Promise<DevicePermission[] | null>>();

export function usePhoneCommand(api: Api | null | undefined): PhoneCommand {
  const remote = Boolean(api?.isRemote);
  const [value, setValue] = useState<PhoneCommand>(remote ? READING : PC_COMMAND);
  useEffect(() => {
    if (!api || !remote || typeof (api as Partial<Api>).devicePermissions !== "function") { setValue(remote ? commandOf([]) : PC_COMMAND); return; }
    let live = true;
    let promise = asked.get(api);
    if (!promise) { promise = api.devicePermissions(); asked.set(api, promise); promise.catch(() => asked.delete(api)); }
    promise.then((permissions) => { if (live) setValue(commandOf(permissions ?? [])); }, () => { if (live) setValue(commandOf([])); });
    return () => { live = false; };
  }, [api, remote]);
  return remote ? value : PC_COMMAND;
}

/** Tests: forget what was read. */
export const forgetPhoneCommand = (api: object) => asked.delete(api);
