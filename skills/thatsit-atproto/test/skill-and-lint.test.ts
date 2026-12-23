import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { formatAtprotoFindings, lintAtprotoFiles } from "../lint/index.ts";

const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_MD = readFileSync(join(SKILL_ROOT, "SKILL.md"), "utf8");

describe("thatsit-atproto SKILL.md", () => {
	it("has valid frontmatter and stays within the small-model line budget (<= 145 lines)", () => {
		assert.match(SKILL_MD, /^---\nname:\s*thatsit-atproto\ndescription:\s*.+\n---/s);
		const lines = SKILL_MD.split("\n").length;
		assert.ok(lines <= 145, `SKILL.md has ${lines} lines (budget <= 145)`);
	});

	it("covers OAuth safety, progress upload/CAS, idempotent outbox, and identically named layouts", () => {
		assert.match(SKILL_MD, /validate:\s*false/);
		assert.match(SKILL_MD, /swapRecord/);
		assert.match(SKILL_MD, /InvalidSwap/);
		assert.match(SKILL_MD, /listRecords/);
		assert.match(SKILL_MD, /applyWrites/);
		assert.match(SKILL_MD, /adoptShared/);
		assert.match(SKILL_MD, /fingerprint/i);
		assert.match(SKILL_MD, /disambiguateLabels/);
		assert.match(SKILL_MD, /lexicon\.garden/);
		assert.match(SKILL_MD, /lexicon\.community/);
		assert.match(SKILL_MD, /pdsls\.dev/);
		assert.match(SKILL_MD, /goat lex resolve/);
		assert.match(SKILL_MD, /goat lex lint/);
		assert.match(SKILL_MD, /goat lex breaking/);
		assert.match(SKILL_MD, /_lexicon\./);
		assert.match(SKILL_MD, /app\.thatsit\.<subdomain>\.<name>/);
	});
});

describe("atproto-lint", () => {
	it("flags non-standard offline_access and broad transition:generic scopes", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/lexicons.ts",
				content: `export const SCOPE = "atproto offline_access transition:generic";`,
			},
		]);
		const rules = findings.map((f) => f.rule);
		assert.ok(rules.includes("nonstandard-offline-access"));
		assert.ok(rules.includes("broad-transition-scope"));
	});

	it("flags loopback redirect URI on web client metadata", () => {
		const findings = lintAtprotoFiles([
			{
				path: "public/.well-known/oauth-client/client-metadata.json",
				content: `{"application_type": "web", "redirect_uris": ["http://127.0.0.1:4173/"]}`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["loopback-web-redirect"]);
	});

	it("flags putRecord/createRecord/applyWrites missing validate: false", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/sync.ts",
				content: `
					await agent.post("com.atproto.repo.putRecord", { input: { repo: did, collection: PROGRESS, rkey, record } });
					await pds.createRecord({ repo: did, collection: SESSION, record });
				`,
			},
		]);
		assert.equal(findings.filter((f) => f.rule === "missing-validate-false").length, 2);
	});

	it("passes putRecord/applyWrites when validate: false is present and ignores #create type literals", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/sync.ts",
				content: `
					type Op = { $type: "com.atproto.repo.applyWrites#create" } | { $type: "com.atproto.repo.applyWrites#delete" };
					await agent.post("com.atproto.repo.putRecord", { input: { repo: did, collection: PROGRESS, rkey, record, swapRecord: cid, validate: false } });
					await pds.applyWrites({ repo: did, writes: [], validate: false });
				`,
			},
		]);
		assert.equal(findings.length, 0);
	});

	it("flags offline-hostile restore() that clears DID_KEY unconditionally", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/auth.ts",
				content: `
					try {
						const session = await client.restore(did);
						return session;
					} catch {
						localStorage.removeItem(DID_KEY);
						return null;
					}
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["unsafe-restore-signout"]);
	});

	it("passes offline-safe restore() that only clears on revocation (including helper predicate)", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/auth.ts",
				content: `
					try {
						return await client.restore(did);
					} catch (err) {
						if (isRevocationError(err)) {
							localStorage.removeItem(DID_KEY);
						}
						return null;
					}
				`,
			},
		]);
		assert.equal(findings.length, 0);
	});

	it("flags hard-capped listRecords pagination", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/sync.ts",
				content: `
					for (let page = 0; page < 10; page++) {
						const res = await agent.get("com.atproto.repo.listRecords", { params: { repo, collection, limit: 100, cursor } });
						cursor = res.data.cursor;
						if (!cursor) break;
					}
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["bounded-list-records"]);
	});

	it("flags TID minting inside flush()", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/sync.ts",
				content: `
					async flush() {
						for (const item of outbox) {
							const rkey = newKey();
							await this.put(SESSION, rkey, item);
						}
					}
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["tid-minted-in-flush"]);
	});

	it("warns on progress putRecord without swapRecord CAS", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/progress.ts",
				content: `
					export async function putProgress(pds: any, rkey: string, record: any) {
						return pds.putRecord({ collection: PROGRESS, rkey, record, validate: false });
					}
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["no-swap-cas"]);
	});

	it("flags adoptShared that skips updates when ID already exists", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/app/boards.ts",
				content: `
					export function adoptShared(geometry: any) {
						if (!allGeometries().some((x) => x.id === geometry.id)) {
							sharedGeometries.push(geometry);
						}
					}
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["adopt-skips-update"]);
	});

	it("warns on slug-only importId without content hash", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/layout/parse.ts",
				content: `
					export function importId(fileName: string): string {
						const slug = fileName.replace(/\\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
						return "import:" + slug;
					}
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["slug-only-identity"]);
	});

	it("flags float conversions in ATProto record encoders", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/records.ts",
				content: `
					export function encodeProgress(wpm: number) {
						return { wpm: Number(wpm.toFixed(1)) };
					}
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["float-in-record"]);
		assert.match(formatAtprotoFindings(findings), /float-in-record/);
	});

	it("flags apex app.thatsit.<name> NSIDs, invalid number/float types, and maxGraphemes on arrays in lexicon schemas", () => {
		const findings = lintAtprotoFiles([
			{
				path: "src/atproto/lexicons.ts",
				content: `
					export const apex = { lexicon: 1, id: "app.thatsit.settings", defs: {} };
					export const rec = {
						lexicon: 1,
						id: "app.thatsit.demo.item",
						defs: {
							main: {
								type: "record",
								key: "tid",
								record: {
									type: "object",
									properties: {
										score: { type: "number" },
										tags: { type: "array", items: { type: "string" }, maxGraphemes: 50 },
										okTags: { type: "array", items: { type: "string", maxGraphemes: 50 }, maxLength: 20 },
									},
								},
							},
						},
					};
				`,
			},
		]);
		assert.deepEqual(findings.map((f) => f.rule), ["lexicon-apex-nsid", "lexicon-float-type", "lexicon-array-maxgraphemes"]);
	});
});
