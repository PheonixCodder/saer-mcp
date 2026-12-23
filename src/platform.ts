import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

export const IS_MAC = process.platform === "darwin";
export const IS_WIN = process.platform === "win32";

export function getHomeDir(): string {
  return process.env.SAER_MCP_HOME?.trim() || join(homedir(), ".saer-mcp");
}

export const HOME_DIR = getHomeDir();
export const OUTPUT_ROOT =
  process.env.SAER_MCP_OUTPUT?.trim() || join(HOME_DIR, "exports");

export function getTodayPktIsoDate(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

export function formatPktTimestamp(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  const rawHour = Number.parseInt(pick("hour"), 10);
  const hour = String(Number.isFinite(rawHour) ? rawHour % 24 : 0).padStart(
    2,
    "0",
  );
  return `${pick("year")}-${pick("month")}-${pick("day")} ${hour}:${pick("minute")}:${pick("second")} PKT`;
}

export function addCalendarDaysIso(isoDate: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m?.[1] || !m[2] || !m[3]) return isoDate;
  const dt = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays),
  );
  return dt.toISOString().slice(0, 10);
}

export function diffCalendarDaysIso(
  fromIso: string,
  toIso: string,
): number | null {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromIso.trim());
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toIso.trim());
  if (!a?.[1] || !a[2] || !a[3] || !b?.[1] || !b[2] || !b[3]) return null;
  const msA = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const msB = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Atomically writes a UTF-8 file using a temp file + rename, with Windows EPERM/EACCES fallback.
 */
export function writeFileAtomicSync(
  target: string,
  content: string,
  mode: number = 0o600,
): void {
  mkdirSync(dirname(target), { recursive: true });
  const tmpFile = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpFile, content, { encoding: "utf8", mode });
  try {
    renameSync(tmpFile, target);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "EPERM" || code === "EACCES" || code === "EXDEV") {
      copyFileSync(tmpFile, target);
      try {
        unlinkSync(tmpFile);
      } catch {
        // Best-effort cleanup of temp file
      }
      return;
    }
    try {
      unlinkSync(tmpFile);
    } catch {
      // Best-effort cleanup of temp file
    }
    throw err;
  }
}

export function chromeExecutable(): string {
  const candidates = [
    process.env.SAER_MCP_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA
      ? `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`
      : undefined,
  ].filter((p): p is string => Boolean(p));

  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      "Google Chrome executable not found. Set SAER_MCP_CHROME to your chrome.exe path.",
    );
  }
  return found;
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function moveToSystemBin(target: string): string {
  if (!existsSync(target)) return target;
  if (IS_MAC) {
    const bin = join(homedir(), ".Trash");
    const name = basename(target);
    const ext = extname(name);
    const dest = existsSync(join(bin, name))
      ? join(bin, `${name.slice(0, name.length - ext.length)}-${Date.now()}${ext}`)
      : join(bin, name);
    renameSync(target, dest);
    return dest;
  }
  if (IS_WIN) {
    const kind = statSync(target).isDirectory()
      ? "DeleteDirectory"
      : "DeleteFile";
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::${kind}(${psQuote(target)}, 'OnlyErrorDialogs', 'SendToRecycleBin')`,
      ],
      { encoding: "utf8", timeout: 30_000, windowsHide: true },
    );
    return "Recycle Bin";
  }
  const bin = join(homedir(), ".local", "share", "Trash", "files");
  mkdirSync(bin, { recursive: true });
  const dest = join(bin, `${basename(target)}-${Date.now()}`);
  renameSync(target, dest);
  return dest;
}
