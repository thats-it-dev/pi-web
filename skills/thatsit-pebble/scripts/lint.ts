#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { formatPebbleFindings, lintPebbleFiles, type PebbleLintFile } from "../lint/index.ts";

const IGNORE_DIRS = new Set(["node_modules", "build", "dist", ".git", "pebble-ui", "screenshots", "test", "dev"]);

function walk(dir: string, root: string, out: PebbleLintFile[]): void {
	for (const entry of readdirSync(dir)) {
		if (IGNORE_DIRS.has(entry)) continue;
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			walk(full, root, out);
		} else if (/(?:^|\/)(?:package\.json|manifest\.json|mdbl\.c)$|\.(?:m?js)$/i.test(entry)) {
			out.push({ path: relative(root, full), content: readFileSync(full, "utf8") });
		}
	}
}

const args = process.argv.slice(2);
const strict = args.includes("--strict");
const target = args.find((a) => !a.startsWith("-")) ?? process.cwd();
const root = resolve(target);

if (!existsSync(root)) {
	console.error(`pebble-lint: path not found: ${root}`);
	process.exit(2);
}

const files: PebbleLintFile[] = [];
if (statSync(root).isFile()) {
	files.push({ path: target, content: readFileSync(root, "utf8") });
} else {
	walk(root, root, files);
}

const findings = lintPebbleFiles(files);
const errors = findings.filter((f) => f.severity === "error");
const warns = findings.filter((f) => f.severity === "warn");

if (findings.length) {
	console.log(formatPebbleFindings(findings));
}
console.log(`pebble-lint: checked ${files.length} file(s) — ${errors.length} error(s), ${warns.length} warning(s)`);

if (errors.length > 0 || (strict && warns.length > 0)) {
	process.exit(1);
}
