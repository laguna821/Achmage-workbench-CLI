import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { HttpError } from "./errors.ts";

// FOFX_RECYCLEONDELETE requests the modern recycle operation on Windows.
// All filenames travel as data, never as PowerShell/AppleScript source.
const recycleWindows = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("3ad05575-8857-4850-9277-11b85bdb8e09")] class ShellFileOperation {}
[ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileOperation {
 void Advise(); void Unadvise(); void SetOperationFlags(uint flags);
 void SetProgressMessage(); void SetProgressDialog(); void SetProperties(); void SetOwnerWindow();
 void ApplyPropertiesToItem(); void ApplyPropertiesToItems(); void RenameItem(); void RenameItems();
 void MoveItem(); void MoveItems(); void CopyItem(); void CopyItems();
 void DeleteItem(IntPtr shellItem, IntPtr sink);
 void DeleteItems(); void NewItem(); void PerformOperations();
 void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
}
public static class WorkbenchRecycle {
 [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
 static extern int SHCreateItemFromParsingName(string path, IntPtr ctx, ref Guid iid, out IntPtr shellItem);
 public static void Move(string path) {
   var drive = new System.IO.DriveInfo(System.IO.Path.GetPathRoot(path));
   if (drive.DriveType != System.IO.DriveType.Fixed) throw new Exception("A local fixed drive is required.");
   var op = (IFileOperation)new ShellFileOperation();
   // DeleteItem consumes an IShellItem*. Keep the exact interface returned for IID_IShellItem.
   var iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"); IntPtr shellItem;
   Marshal.ThrowExceptionForHR(SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out shellItem));
   try {
     op.SetOperationFlags(0x00080000 | 0x00100000 | 0x2000 | 0x0400 | 0x0010 | 0x0004);
     op.DeleteItem(shellItem, IntPtr.Zero); op.PerformOperations();
     bool aborted; op.GetAnyOperationsAborted(out aborted);
     if (aborted) throw new Exception("Recycle operation cancelled.");
   } finally {
     Marshal.Release(shellItem);
   }
 }
}
'@
[WorkbenchRecycle]::Move($env:WORKBENCH_RECYCLE_FILE)
`;

const recycleMac = `ObjC.import('Foundation');
function run(args) {
  const error = Ref();
  if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(args[0]), null, error))
    throw Error(ObjC.unwrap(error[0].localizedDescription));
}`;

export function systemTrash(path: string): void {
  const windows = process.platform === "win32";
  const mac = process.platform === "darwin";
  const executable = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : mac ? "/usr/bin/osascript" : "gio";
  const args = windows ? ["-NoProfile", "-NonInteractive", "-STA", "-Command", recycleWindows] :
    mac ? ["-l", "JavaScript", "-e", recycleMac, path] : ["trash", "--", path];
  const result = spawnSync(executable, args, { timeout: 20000, windowsHide: true, encoding: "utf8",
    ...(windows ? { env: { ...process.env, WORKBENCH_RECYCLE_FILE: path } } : {}) });
  if (result.error || result.status !== 0 || existsSync(path))
    throw new HttpError(409, "system_trash_failed", "시스템 휴지통으로 옮기지 못했습니다. " + (result.error?.message ?? result.stderr?.trim() ?? ""));
}
