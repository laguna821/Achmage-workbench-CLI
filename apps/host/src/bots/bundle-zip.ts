import { inflateRawSync } from "node:zlib";
import { BUNDLE_LIMITS } from "@workbench/contracts";

// The one file of a 건네기 bundle (0.5.8 unit 55b, E2) is a plain zip: any computer opens it without Workbench.
//
// Written: every entry STORED (no compression), names in UTF-8 (flag bit 11), one fixed date (1980-01-01 00:00, so no time
// of this machine goes out), no extra fields, no comment, Unix mode 0644 regular file.
//
// Read: STRICT. The file is data from someone else — it is parsed here and nothing in it is run. Refused, with one plain
// line, before anything further is read: a file over the size bound; no or several end records; a comment or bytes after
// the end record; zip64; split archives; more entries than the bound; an entry that is encrypted, a link (Unix mode), a
// folder (other than an empty `역할/`), compressed by anything but store / deflate; a name that is not UTF-8 (or plain
// ASCII), absolute, with a drive, a backslash, `.` / `..`, an empty segment, a control or invisible character, deeper
// than the bound or longer than the bound; two names equal after Unicode NFC and case folding; a local header that does
// not match its central entry; entries whose data overlap each other or the central directory; a declared size over the
// part bound or a total over the archive bound; deflate output past the declared size (inflate is capped, so a bomb stops
// at the bound); a CRC that does not match; (review L1) any byte not accounted for — the local entries must run with no
// gap from offset 0 in central-directory order up to the central directory, each local header equal to its central
// entry, no data descriptors — so a streaming reader and Workbench read the same file. Nothing is written to disk here.

export class BundleRefused extends Error {
  readonly code = "bundle_refused";
  constructor(line: string) { super(line); }
}

const refuse = (line: string): never => { throw new BundleRefused(line); };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) crc = CRC_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 1980-01-01 00:00 in DOS form: no time of this machine goes out. */
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
const DOS_TIME = 0;

/** A zip of stored entries, in the order given. Names must already be the bundle's fixed names. */
export function writeZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, entry.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, 2.0
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(((0o100644 << 16) >>> 0), 38); // regular file, rw-r--r--
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + entry.data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, directory, end]);
}

/** Characters no entry name (and no text of a bundle) may hold: controls, invisible and direction marks. */
export const NAME_REFUSED = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;

/** The key two names collide on (NFC, case folded): `A.md` and `a.md`, or NFD and NFC forms of the same Hangul. */
export const nameKey = (name: string) => name.normalize("NFC").toLocaleLowerCase("en-US");

function checkName(name: string, limits: typeof BUNDLE_LIMITS): string {
  if (!name) refuse("이름이 빈 항목이 있습니다.");
  if (name.length > limits.name) refuse(`이름이 너무 긴 항목이 있습니다(${limits.name}자까지).`);
  if (NAME_REFUSED.test(name)) refuse("이름에 보이지 않는 글자나 제어 글자가 든 항목이 있습니다.");
  if (name.includes("\\")) refuse("이름에 역슬래시(\\)가 든 항목이 있습니다.");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) refuse("절대 경로로 된 항목이 있습니다.");
  const folder = name.endsWith("/");
  const segments = (folder ? name.slice(0, -1) : name).split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) refuse("「.」, 「..」 또는 빈 경로가 든 항목이 있습니다.");
  if (segments.length - 1 > limits.depth) refuse(`폴더가 너무 깊은 항목이 있습니다(${limits.depth}단계까지).`);
  return name.normalize("NFC");
}

export type ZipEntry = { name: string; data: Buffer };

/** Reads a bundle's zip by the rules above; the entries (folders dropped) or a BundleRefused with one plain line. */
export function readZip(bytes: Buffer, limits: typeof BUNDLE_LIMITS = BUNDLE_LIMITS): ZipEntry[] {
  if (bytes.length > limits.fileBytes) refuse(`파일이 너무 큽니다(${Math.round(limits.fileBytes / 1024 / 1024)} MB까지).`);
  if (bytes.length < 22) refuse("묶음 파일이 아닙니다(zip이 아닙니다).");
  // The end record must be the last 22 bytes: no comment, nothing after it (a second archive glued on is refused).
  const endAt = bytes.length - 22;
  if (bytes.readUInt32LE(endAt) !== 0x06054b50) refuse("묶음 파일이 아니거나 끝에 다른 내용이 붙어 있습니다.");
  for (let at = Math.max(0, endAt - 65_557); at < endAt; at += 1) {
    if (bytes[at] === 0x50 && bytes.readUInt32LE(at) === 0x06054b50) refuse("끝 표시가 둘 이상 있습니다(겹친 묶음).");
  }
  const disk = bytes.readUInt16LE(endAt + 4), cdDisk = bytes.readUInt16LE(endAt + 6);
  const onDisk = bytes.readUInt16LE(endAt + 8), total = bytes.readUInt16LE(endAt + 10);
  const cdSize = bytes.readUInt32LE(endAt + 12), cdOffset = bytes.readUInt32LE(endAt + 16), comment = bytes.readUInt16LE(endAt + 20);
  if (disk !== 0 || cdDisk !== 0 || onDisk !== total) refuse("여러 조각으로 나뉜 묶음은 받지 않습니다.");
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) refuse("zip64 묶음은 받지 않습니다.");
  if (comment !== 0) refuse("끝에 설명이 붙은 묶음은 받지 않습니다.");
  if (total > limits.entries) refuse(`항목이 너무 많습니다(${limits.entries}개까지, 지금 ${total}개).`);
  if (cdOffset + cdSize !== endAt) refuse("목록의 자리가 맞지 않습니다.");

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let unpacked = 0, at = cdOffset, expectedAt = 0;
  for (let index = 0; index < total; index += 1) {
    if (at + 46 > endAt || bytes.readUInt32LE(at) !== 0x02014b50) refuse("목록이 깨져 있습니다.");
    const madeBy = bytes.readUInt16LE(at + 4) >>> 8;
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10);
    const crc = bytes.readUInt32LE(at + 16), packed = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28), extraLength = bytes.readUInt16LE(at + 30), commentLength = bytes.readUInt16LE(at + 32);
    const startDisk = bytes.readUInt16LE(at + 34), external = bytes.readUInt32LE(at + 38), localAt = bytes.readUInt32LE(at + 42);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > endAt) refuse("목록이 깨져 있습니다.");
    const rawName = bytes.subarray(at + 46, at + 46 + nameLength);
    at = next;
    if (flags & 0x0001 || flags & 0x0040) refuse("암호가 걸린 항목은 받지 않습니다.");
    if (startDisk !== 0) refuse("여러 조각으로 나뉜 묶음은 받지 않습니다.");
    if (packed === 0xffffffff || size === 0xffffffff || localAt === 0xffffffff) refuse("zip64 묶음은 받지 않습니다.");
    let name: string;
    if (flags & 0x0800) {
      try { name = new TextDecoder("utf-8", { fatal: true }).decode(rawName); } catch { name = refuse("이름이 UTF-8이 아닌 항목이 있습니다."); }
    } else {
      if (rawName.some((byte) => byte > 0x7e)) refuse("이름의 글자 인코딩을 알 수 없는 항목이 있습니다(UTF-8 표시 없음).");
      name = rawName.toString("latin1");
    }
    const kept = checkName(name, limits);
    // A link (Unix mode S_IFLNK) or any non-regular file is refused; folders are only skipped when empty.
    const mode = madeBy === 3 ? (external >>> 16) & 0xf000 : 0;
    if (mode === 0xa000) refuse("링크로 된 항목은 받지 않습니다.");
    if (mode !== 0 && mode !== 0x8000 && mode !== 0x4000) refuse("보통 파일이 아닌 항목이 있습니다.");
    const key = nameKey(kept);
    if (seen.has(key)) refuse("같은 이름(대소문자나 한글 조합만 다른 이름 포함)의 항목이 둘 있습니다.");
    seen.add(key);
    // L1 (review): ONE reading of the file — the local entries follow each other with no gap from offset 0, in the central
    // directory's order, and each local header says exactly what its central entry says (no data descriptor).
    if (flags & 0x0008) refuse("크기를 뒤에 적는 항목(데이터 설명자)은 받지 않습니다.");
    if (localAt !== expectedAt) refuse(expectedAt === 0 ? "파일 앞에 알 수 없는 내용이 있습니다." : "항목 사이에 알 수 없는 내용이 있습니다.");
    if (localAt + 30 > cdOffset || bytes.readUInt32LE(localAt) !== 0x04034b50) refuse("항목의 머리가 깨져 있습니다.");
    const localName = bytes.readUInt16LE(localAt + 26), localExtra = bytes.readUInt16LE(localAt + 28);
    if (!bytes.subarray(localAt + 30, localAt + 30 + localName).equals(rawName)) refuse("항목의 머리와 목록의 이름이 다릅니다.");
    if (bytes.readUInt16LE(localAt + 6) !== flags || bytes.readUInt16LE(localAt + 8) !== method || bytes.readUInt32LE(localAt + 14) !== crc
      || bytes.readUInt32LE(localAt + 18) !== packed || bytes.readUInt32LE(localAt + 22) !== size) refuse("항목의 머리와 목록이 서로 다른 것을 적고 있습니다.");
    const dataAt = localAt + 30 + localName + localExtra;
    const dataEnd = dataAt + packed;
    if (dataEnd > cdOffset) refuse("항목의 내용이 목록과 겹칩니다.");
    expectedAt = dataEnd;
    if (kept.endsWith("/") || mode === 0x4000) {
      if (size !== 0 || packed !== 0) refuse("내용이 든 폴더 항목이 있습니다.");
      continue;
    }
    if (method !== 0 && method !== 8) refuse("알 수 없는 방식으로 압축된 항목이 있습니다.");
    if (size > limits.partBytes) refuse(`한 부분이 너무 큽니다(${Math.round(limits.partBytes / 1024)} KB까지).`);
    unpacked += size;
    if (unpacked > limits.totalBytes) refuse("풀었을 때 너무 커지는 묶음입니다.");
    const raw = bytes.subarray(dataAt, dataEnd);
    let data: Buffer;
    if (method === 0) {
      if (packed !== size) refuse("크기가 맞지 않는 항목이 있습니다.");
      data = Buffer.from(raw);
    } else {
      try { data = inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }); } catch { data = refuse("풀 수 없거나 적힌 크기보다 커지는 항목이 있습니다."); }
      if (data.length !== size) refuse("크기가 맞지 않는 항목이 있습니다.");
    }
    if (crc32(data) !== crc) refuse("내용이 손상된 항목이 있습니다(CRC).");
    entries.push({ name: kept, data });
  }
  if (at !== endAt) refuse("목록 뒤에 알 수 없는 내용이 있습니다.");
  if (expectedAt !== cdOffset) refuse("마지막 항목과 목록 사이에 알 수 없는 내용이 있습니다.");
  return entries;
}
