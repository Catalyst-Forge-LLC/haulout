#!/usr/bin/env node
/**
 * Copy the userscript and sample haul into site/static for haulout.dev.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { syncVersion } from "./sync-version.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
syncVersion(root);
const dest = join(root, "site", "static");
const sampleDir = join(root, "site", "sample");
mkdirSync(dest, { recursive: true });
mkdirSync(sampleDir, { recursive: true });
copyFileSync(join(root, "haulout.user.js"), join(dest, "haulout.user.js"));
copyFileSync(join(root, "examples", "kitchen-reno.md"), join(dest, "example.md"));
copyFileSync(join(root, "examples", "kitchen-reno.json"), join(dest, "example.json"));
copyFileSync(join(root, "examples", "kitchen-reno.md"), join(sampleDir, "example.md"));
