export type AtprotoLintSeverity = "error" | "warn";

export type AtprotoLintRule =
	| "nonstandard-offline-access"
	| "broad-transition-scope"
	| "loopback-web-redirect"
	| "missing-validate-false"
	| "unsafe-restore-signout"
	| "bounded-list-records"
	| "tid-minted-in-flush"
	| "no-swap-cas"
	| "adopt-skips-update"
	| "float-in-record"
	| "slug-only-identity"
	| "lexicon-float-type"
	| "lexicon-array-maxgraphemes"
	| "lexicon-apex-nsid";

export interface AtprotoLintFinding {
	file: string;
	line: number;
	rule: AtprotoLintRule;
	severity: AtprotoLintSeverity;
	message: string;
	fix: string;
}

export interface AtprotoLintFile {
	path: string;
	content: string;
}

function lineOf(text: string, index: number): number {
	let line = 1;
	for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
	return line;
}

function stripComments(src: string): string {
	return src
		.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
		.replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p1: string) => p1 + " ".repeat(m.length - p1.length));
}

function lintSingle(file: AtprotoLintFile): AtprotoLintFinding[] {
	const findings: AtprotoLintFinding[] = [];
	const { path, content } = file;
	const clean = /\.(?:ts|js|mjs|tsx|jsx)$/i.test(path) ? stripComments(content) : content;

	const push = (rule: AtprotoLintRule, severity: AtprotoLintSeverity, index: number, message: string, fix: string) => {
		findings.push({ file: path, line: lineOf(content, index), rule, severity, message, fix });
	};

	// 1. Non-standard offline_access scope
	for (const m of clean.matchAll(/\boffline_access\b/g)) {
		push(
			"nonstandard-offline-access",
			"error",
			m.index ?? 0,
			'Non-standard OIDC scope "offline_access" in ATProto OAuth.',
			'Remove offline_access; ATProto grants refresh tokens via grant_types: ["authorization_code", "refresh_token"] with granular repo:<nsid> scopes.',
		);
	}

	// 2. Blanket transition:generic scope
	for (const m of clean.matchAll(/\btransition:generic\b/g)) {
		push(
			"broad-transition-scope",
			"error",
			m.index ?? 0,
			'Broad "transition:generic" scope requests full account access.',
			"Request granular scopes: atproto repo:<your.lexicon.nsid> ...",
		);
	}

	// 3. Loopback redirect_uri on web client
	if (/application_type["']?\s*:\s*["']web["']/.test(clean)) {
		for (const m of clean.matchAll(/http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])/gi)) {
			push(
				"loopback-web-redirect",
				"error",
				m.index ?? 0,
				"Loopback http:// redirect URI on an application_type: \"web\" client (rejected by ATProto auth servers).",
				"Use https:// redirect URIs only for web clients.",
			);
		}
	}

	// 4. Custom-namespace putRecord / createRecord / applyWrites without validate: false
	for (const m of clean.matchAll(/(?:com\.atproto\.repo\.|\.)(putRecord|createRecord|applyWrites)(?!#)\b/g)) {
		const idx = m.index ?? 0;
		const after = clean.slice(idx + m[0].length, Math.min(clean.length, idx + m[0].length + 40));
		// For method calls like pds.putRecord(...), only check calls passing an object literal or payload (skip property access / definitions).
		if (m[0].startsWith(".") && !/^\s*\(/.test(after)) continue;
		const start = Math.max(0, idx - 60);
		const end = Math.min(clean.length, idx + 420);
		const windowText = clean.slice(start, end);
		// Skip if this is clearly a delegating wrapper call forwarding a prebuilt params object (no object literal `{`).
		if (m[0].startsWith(".") && !/^\s*\(\s*\{/.test(after)) continue;
		if (!/\bvalidate\s*:\s*false\b/.test(windowText)) {
			push(
				"missing-validate-false",
				"error",
				idx,
				`${m[1]} called without validate: false (Bluesky PDSes reject unknown custom lexicons).`,
				"Pass validate: false on putRecord/createRecord/applyWrites for custom namespaces and validate locally in unit tests.",
			);
		}
	}

	// 5. Offline-hostile restore(): clearing DID_KEY unconditionally inside catch
	for (const m of clean.matchAll(/\.restore\s*\([^)]*\)[\s\S]{0,240}catch\s*(?:\([^)]*\))?\s*\{([\s\S]{0,240})\}/g)) {
		const body = m[1];
		if (/removeItem\s*\(/.test(body) && !/(?:Token|Revok|Revoc|Invalid|Auth|status|401|400|deleted)/i.test(body)) {
			push(
				"unsafe-restore-signout",
				"error",
				m.index ?? 0,
				"restore() catch block unconditionally clears stored DID on any error (signs user out when offline).",
				"Only clear DID_KEY on explicit token revocation/invalidity; keep the stored DID on transient network errors.",
			);
		}
	}

	// 6. Hard-capped listRecords pagination (e.g. page < 10)
	for (const m of clean.matchAll(/for\s*\([^\n]*<\s*(?:[1-9]|1[0-9]|20)\b[^\n]*\)[\s\S]{0,360}listRecords/g)) {
		push(
			"bounded-list-records",
			"error",
			m.index ?? 0,
			"listRecords pagination is hard-capped to a small fixed page count (silently truncates larger repos).",
			"Paginate with do { ... cursor = res.cursor; } while (cursor) until exhausted.",
		);
	}

	// 7. Minting TID inside flush() instead of at event creation time
	for (const m of clean.matchAll(/\bflush\s*\([^)]*\)[^{]*\{([\s\S]{0,900})\}/g)) {
		const body = m[1];
		if (/\b(?:newKey|TID\.nextStr)\s*\(/.test(body)) {
			push(
				"tid-minted-in-flush",
				"error",
				m.index ?? 0,
				"TID rkey is minted inside flush() instead of at event creation time (misdates offline records and duplicates on retry).",
				"Mint rkey = TID.nextStr() when the event is queued and reuse that exact rkey in flush().",
			);
		}
	}

	// 8. Overwriting progress via putRecord without swapRecord CAS
	if (/\bPROGRESS\b|progress/i.test(path) || /putProgress|syncProgress|syncAllProgress/i.test(clean)) {
		for (const m of clean.matchAll(/putRecord[\s\S]{0,200}\}/g)) {
			if (!/\bswapRecord\b/.test(clean)) {
				push(
					"no-swap-cas",
					"warn",
					m.index ?? 0,
					"Progress putRecord does not pass swapRecord (optimistic CAS) — concurrent device updates can clobber each other.",
					"Track each record's cid from listRecords/putRecord and pass swapRecord: cid (re-pull, merge, and retry on InvalidSwap).",
				);
				break;
			}
		}
	}

	// 9. adoptShared skipping updates when ID already exists
	for (const m of clean.matchAll(/adoptShared\s*\([^)]*\)[^{]*\{([\s\S]{0,700})\}/g)) {
		const body = m[1];
		const skipsOnSome = /if\s*\(\s*![^;{}]*\.some\s*\([\s\S]{0,80}===\s*[^;{}]*\.id/.test(body);
		const earlyReturnExisting = /if\s*\([^)]*(?:exists|has\s*\(|some\s*\(|find\s*\()[^)]*\)\s*return\b/.test(body);
		if ((skipsOnSome || earlyReturnExisting) && !/filter\s*\([^)]*!==/.test(body) && !/upsert|replace|findIndex/i.test(body)) {
			push(
				"adopt-skips-update",
				"error",
				m.index ?? 0,
				"adoptShared skips already-registered shared IDs instead of upserting updated remote records.",
				"Upsert by ID (replace existing geometry/keymap in memory and IndexedDB) whenever a shared layout record changes.",
			);
		}
	}

	// 10. Filename slug used as sole import ID without content hash
	for (const m of clean.matchAll(/function\s+importId\s*\([^)]*\)[^{]*\{([\s\S]{0,400})\}/g)) {
		const body = m[1];
		if (!/hash|sha|fingerprint|digest|fnv/i.test(body)) {
			push(
				"slug-only-identity",
				"warn",
				m.index ?? 0,
				"importId derives identity from filename slug alone (identically named files silently collide and inherit stats).",
				"Combine a readable slug with a deterministic content hash/fingerprint so distinct files never collide and identical files converge.",
			);
		}
	}

	// 11. Float conversion inside ATProto record encoders (DAG-CBOR rejects floats)
	if (/(?:com\.atproto\.repo\.|putRecord|createRecord|applyWrites|toRecord|encodeProgress|encodeSession)/.test(clean)) {
		for (const m of clean.matchAll(/\bparseFloat\s*\(|Number\s*\([^)]*\.toFixed\s*\(/g)) {
			push(
				"float-in-record",
				"error",
				m.index ?? 0,
				"Floating-point conversion in ATProto record module (DAG-CBOR rejects floats).",
				"Store fixed-point integers with Math.round(...) instead of parseFloat/toFixed.",
			);
		}
	}

	// 12. Lexicon schema pitfalls (apex NSID, invalid number/float type, or maxGraphemes on array)
	if (/lexicon/i.test(path) || /["']?lexicon["']?\s*:\s*1\b/.test(clean)) {
		for (const m of clean.matchAll(/["']?id["']?\s*:\s*["'](app\.thatsit\.[a-zA-Z0-9-]+)["']/g)) {
			push(
				"lexicon-apex-nsid",
				"error",
				m.index ?? 0,
				`Lexicon NSID "${m[1]}" uses the apex authority thatsit.app instead of a subdomain.`,
				"Always use a subdomain of thatsit.app: app.thatsit.<subdomain>.<name> (DNS _lexicon.<subdomain>.thatsit.app).",
			);
		}
		for (const m of clean.matchAll(/["']?type["']?\s*:\s*["'](?:number|float)["']/g)) {
			push(
				"lexicon-float-type",
				"error",
				m.index ?? 0,
				'ATProto Lexicon has no "number" or "float" type (DAG-CBOR is integer-only).',
				'Use type: "integer" with fixed-point scaling (e.g., tenths or ms*16).',
			);
		}
		for (const m of clean.matchAll(/["']?type["']?\s*:\s*["']array["']/g)) {
			const start = m.index ?? 0;
			let depth = 0;
			let topLevel = "";
			for (let i = start; i < clean.length; i++) {
				const ch = clean[i];
				if (ch === "{") depth++;
				else if (ch === "}") {
					if (depth === 0) break;
					depth--;
				} else if (depth === 0) {
					topLevel += ch;
				}
			}
			if (/["']?maxGraphemes["']?\s*:/.test(topLevel)) {
				push(
					"lexicon-array-maxgraphemes",
					"error",
					start,
					"maxGraphemes on a Lexicon array is silently ignored, leaving the array unbounded.",
					"Use maxLength to bound arrays (maxGraphemes only applies to strings).",
				);
			}
		}
	}

	const seen = new Set<string>();
	return findings.filter((f) => {
		const k = `${f.file}:${f.line}:${f.rule}`;
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

export function lintAtprotoFiles(files: AtprotoLintFile[]): AtprotoLintFinding[] {
	return files.flatMap(lintSingle);
}

export function formatAtprotoFindings(findings: AtprotoLintFinding[]): string {
	return findings.map((f) => `${f.file}:${f.line} [${f.rule}] (${f.severity}) ${f.message} Fix: ${f.fix}`).join("\n");
}
