// Where the program and its files live. Works from source and from the compiled desktop .exe.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// A compiled Bun program keeps its code in a virtual folder: "$bunfs" (Linux/macOS) or "~BUN" (Windows).
const selfUrl = import.meta.url.toUpperCase();
export const COMPILED = selfUrl.includes("$BUNFS") || selfUrl.includes("%7EBUN") || selfUrl.includes("~BUN");

// The project folder when running from source; the folder of the .exe when compiled.
export const ROOT_DIR = COMPILED ? dirname(process.execPath) : fileURLToPath(new URL("..", import.meta.url));
