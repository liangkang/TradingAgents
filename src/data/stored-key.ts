// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * A key the fork's sources read from credentials.json (Jin10's token, DeepSeek's key for web search),
 * beside the app's own keys. The file is read only when it is the user's own and not open to others, as
 * the app reads its keys (src/store/private-file.ts); otherwise the key is not used.
 */
import { readFileSync, statSync } from "node:fs";
import { resolvePaths } from "../config/paths.js";

/** The `field` of credentials.json in the configuration directory; none when it is not there or not safe. */
export function storedKey(field: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  try {
    const path = resolvePaths(env).credentials;
    const stat = statSync(path);
    if (process.platform !== "win32" && (stat.uid !== process.getuid?.() || stat.mode & 0o077))
      return undefined;
    const stored = (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)[field];
    return typeof stored === "string" && stored.trim() ? stored.trim() : undefined;
  } catch {
    return undefined;
  }
}
