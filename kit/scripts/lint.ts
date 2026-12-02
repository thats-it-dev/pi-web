#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { formatFindings, lintKitFiles, type LintFile } from "../lint/index.ts";

const target = resolve(process.argv[2] ?? process.cwd());
const cdnMode = process.argv.includes("--cdn");
const appNameIdx = process.argv.indexOf("--app-name");
const appName = appNameIdx >= 0 ? process.argv[appNameIdx + 1] : undefined;

function collect(dir: string, out: LintFile[]): void {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (["node_modules", "dist", ".git", ".kit", "test-results"].includes(entry.name)) continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) collect(full, out);
		else if (/\.(?:ts|tsx|js|jsx|css|html)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
			out.push({ path: relative(target, full), content: readFileSync(full, "utf8") });
		}
	}
}

const files: LintFile[] = [];
for (const sub of ["src", "index.html"]) {
	const p = join(target, sub);
	try {
		if (sub.endsWith(".html")) files.push({ path: sub, content: readFileSync(p, "utf8") });
		else collect(p, files);
	} catch {}
}

const findings = lintKitFiles(files, { cdnMode, appName });
if (findings.length > 0) {
	console.error(formatFindings(findings));
	process.exit(1);
}
console.log(`kit-lint: ${files.length} files clean`);
