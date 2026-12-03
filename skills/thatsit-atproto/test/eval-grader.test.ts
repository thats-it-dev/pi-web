import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ATPROTO_EVAL_CASES } from "../evals/cases.ts";
import { extractCode, gradeAtprotoCase } from "../evals/grader.ts";
import { assertDagCborValid, MockPds, PdsError } from "../evals/mock-pds.ts";

describe("MockPds protocol enforcement", () => {
	it("rejects custom namespace writes without validate: false", async () => {
		const pds = new MockPds("did:plc:alice");
		await assert.rejects(
			() => pds.putRecord({ collection: "app.thatsit.typing.progress", rkey: "k1", record: { n: 1 } }),
			(err: unknown) => err instanceof PdsError && err.error === "InvalidRecord",
		);
		const ok = await pds.putRecord({ collection: "app.thatsit.typing.progress", rkey: "k1", record: { n: 1 }, validate: false });
		assert.ok(ok.cid.startsWith("bafyreimock"));
	});

	it("rejects floating-point numbers (DAG-CBOR)", async () => {
		assert.throws(() => assertDagCborValid({ wpm: 72.5 }), /float/i);
		const pds = new MockPds("did:plc:alice");
		await assert.rejects(
			() => pds.putRecord({ collection: "app.thatsit.typing.session", rkey: "s1", record: { wpm: 72.5 }, validate: false }),
			(err: unknown) => err instanceof PdsError && err.error === "InvalidRecord",
		);
	});

	it("enforces swapRecord CAS and throws InvalidSwap on stale CID", async () => {
		const pds = new MockPds("did:plc:alice");
		const r1 = await pds.putRecord({ collection: "app.thatsit.typing.progress", rkey: "p1", record: { n: 10 }, validate: false, swapRecord: null });
		// Creating again with swapRecord: null fails
		await assert.rejects(
			() => pds.putRecord({ collection: "app.thatsit.typing.progress", rkey: "p1", record: { n: 20 }, validate: false, swapRecord: null }),
			(err: unknown) => err instanceof PdsError && err.error === "InvalidSwap",
		);
		// Updating with current CID succeeds
		const r2 = await pds.putRecord({ collection: "app.thatsit.typing.progress", rkey: "p1", record: { n: 20 }, validate: false, swapRecord: r1.cid });
		assert.notEqual(r2.cid, r1.cid);
		// Updating with stale r1.cid fails
		await assert.rejects(
			() => pds.putRecord({ collection: "app.thatsit.typing.progress", rkey: "p1", record: { n: 30 }, validate: false, swapRecord: r1.cid }),
			(err: unknown) => err instanceof PdsError && err.error === "InvalidSwap",
		);
	});

	it("paginates > 1000 records across 100-record pages", async () => {
		const pds = new MockPds("did:plc:alice");
		for (let i = 0; i < 250; i++) pds.seed("app.thatsit.typing.session", `k${String(i).padStart(4, "0")}`, { i });
		let cursor: string | undefined;
		let total = 0;
		let pages = 0;
		do {
			const res = await pds.listRecords({ repo: "did:plc:alice", collection: "app.thatsit.typing.session", limit: 100, cursor });
			total += res.records.length;
			pages++;
			cursor = res.cursor;
		} while (cursor);
		assert.equal(total, 250);
		assert.equal(pages, 3);
	});

	it("applies atomic batch writes via applyWrites", async () => {
		const pds = new MockPds("did:plc:alice");
		await pds.applyWrites({
			validate: false,
			writes: [
				{ $type: "com.atproto.repo.applyWrites#create", collection: "app.thatsit.typing.session", rkey: "s1", value: { wpm: 70 } },
				{ $type: "com.atproto.repo.applyWrites#create", collection: "app.thatsit.typing.session", rkey: "s2", value: { wpm: 80 } },
			],
		});
		assert.equal(pds.snapshot("app.thatsit.typing.session").length, 2);
	});
});

describe("atproto eval grader", () => {
	it("extracts fenced TS code and strips <think> tags", () => {
		const raw = "<think>planning...</think>\nHere is the code:\n```ts\nexport const x = 1;\n```\n";
		assert.equal(extractCode(raw), "export const x = 1;");
	});

	it("fails a buggy pds-pagination-and-cbor implementation", async () => {
		const c = ATPROTO_EVAL_CASES.find((x) => x.id === "pds-pagination-and-cbor")!;
		const buggy = `
			export const PROGRESS = "app.thatsit.typing.progress";
			export async function listAllRecords(pds: any, repo: string, collection: string) {
				const out: any[] = [];
				let cursor: string | undefined;
				for (let page = 0; page < 10 && (page === 0 || cursor); page++) {
					const res = await pds.listRecords({ repo, collection, limit: 100, cursor });
					for (const r of res.records) out.push({ uri: r.uri, rkey: r.uri.split("/").pop(), cid: r.cid, value: r.value });
					cursor = res.cursor;
				}
				return out;
			}
			export function encodeProgressRecord(input: any) { return input; }
			export async function putProgressWithBackoff(pds: any, repo: string, rkey: string, input: any) {
				return pds.putRecord({ repo, collection: PROGRESS, rkey, record: input });
			}
		`;
		const grade = await gradeAtprotoCase(c, buggy);
		assert.equal(grade.pass, false);
		assert.ok(grade.lintErrors.some((e) => e.includes("bounded-list-records")));
		assert.ok(grade.behaviorErrors.some((e) => e.includes("1250")));
	});
});
