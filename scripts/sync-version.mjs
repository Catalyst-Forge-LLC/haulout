#!/usr/bin/env node
/**
 * Copy package.json "version" into the userscript and APP_FACTS.
 * LocalHelm bumps package.json. Tampermonkey reads @version. Keep one number.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function syncVersion(repoRoot = root) {
  const version = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("package.json version is not semver: " + version);
  }

  const scriptPath = join(repoRoot, "haulout.user.js");
  let script = readFileSync(scriptPath, "utf8");
  const edits = [
    [/\/\/ @version\s+\S+/, "// @version      " + version, "@version"],
    [/const VERSION = "[^"]+"/, 'const VERSION = "' + version + '"', "VERSION"],
    [/\|\| "[^"]+"\) \+ " on "/, '|| "' + version + '") + " on "', "console fallback"]
  ];
  for (const [pattern, replacement, label] of edits) {
    if (!pattern.test(script)) throw new Error("sync-version: missing " + label + " in haulout.user.js");
    script = script.replace(pattern, replacement);
  }
  writeFileSync(scriptPath, script);

  const factsPath = join(repoRoot, "APP_FACTS.md");
  let facts = readFileSync(factsPath, "utf8");
  if (!/^version: \S+$/m.test(facts)) throw new Error("sync-version: missing version in APP_FACTS.md");
  facts = facts.replace(/^version: \S+$/m, "version: " + version);
  writeFileSync(factsPath, facts);
  return version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log("version synced to " + syncVersion());
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
