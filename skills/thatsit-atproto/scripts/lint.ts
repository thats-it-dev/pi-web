#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { formatAtprotoFindings, lintAtprotoFiles, type AtprotoLintFile } from "../lint/index.ts";

const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".kit", "test-results", "coverage", "evals"]);
const EXTS = new Set([".ts", ".tsx", ".js", ".mjs", ".json"]);

function collectFiles(root: string, dir: string, out: AtprotoLintFile[]): void {
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return;
	}
	for (const name of entries) {
		if (SKIP_DIRS.has(name)) continue;
		const full = join(dir, name);
		let st;
		try {
			st = statSync(full);
		} catch {
			continue;
		}
		if (st.isDirectory()) {
			collectFiles(root, full, out);
		} else if (st.isFile() && EXTS.has(extname(name))) {
			const rel = relative(root, full);
			if (rel.startsWith("test/") || rel.startsWith("e2e/") || /\.test\.[tj]s$/i.test(rel)) continue;
			// Only scan source/config files that touch ATProto or layout/sync identity
			const content = readFileSync(full, "utf8");
			if (
				/(?:atproto|oauth|lexicon)/i.test(rel) ||
				/(?:@atproto\/|com\.atproto\.repo\.|offline_access|transition:generic|oauth-client|client-metadata|adoptShared|function\s+importId|putProgress|syncNow|listRecords|application_type["']?\s*:\s*["']web["'])/.test(
					content,
				)
			) {
				out.push({ path: rel, content });
			}
		}
	}
}

const target = resolve(process.argv[2] ?? process.cwd());
const files: AtprotoLintFile[] = [];
for (const sub of ["src", "public"]) {
	collectFiles(target, join(target, sub), files);
}
if (files.length === 0) {
	collectFiles(target, target, files);
}

const findings = lintAtprotoFiles(files);
const errors = findings.filter((f) => f.severity === "error");
const warns = findings.filter((f) => f.severity === "warn");

if (findings.length > 0) {
	console.log(formatAtprotoFindings(findings));
}
console.log(`\natproto-lint: scanned ${files.length} file(s), ${errors.length} error(s), ${warns.length} warning(s).`);
if (errors.length > 0) process.exit(1);
