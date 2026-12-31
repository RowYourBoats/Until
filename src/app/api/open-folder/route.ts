import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import { spawn } from "child_process";
import { findEventFolder } from "@/lib/eventFolders";

/**
 * PC-only: open a horizon's project folder in the OS file browser. Browsers
 * block file:// links from an http page, so the board asks the local server
 * to do it. The client sends only the event id; the path is derived from the
 * server's own events.json, never from the request.
 */
const filePath = path.join(process.cwd(), "data", "events.json");

export async function POST(request: Request) {
  if (process.env.NEXT_PUBLIC_UNTIL_PC !== "1") {
    return NextResponse.json({ success: false, error: "Folders are only available on the PC" }, { status: 404 });
  }
  try {
    const { id } = await request.json();
    if (typeof id !== "string") {
      return NextResponse.json({ success: false, error: "Missing id" }, { status: 400 });
    }
    const events: any[] = JSON.parse(await fs.readFile(filePath, "utf8"));
    const event = events.find((e) => e.id === id && !e.deletedAt);
    if (!event) {
      return NextResponse.json({ success: false, error: "Unknown horizon" }, { status: 404 });
    }
    const folder = await findEventFolder(event);
    if (!folder) {
      return NextResponse.json({ success: false, error: "No folder on disk for this horizon" }, { status: 404 });
    }
    const opener = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    spawn(opener, [folder], { detached: true, stdio: "ignore" }).unref();
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("open-folder error:", error);
    return NextResponse.json({ success: false, error: String(error) }, { status: 500 });
  }
}
