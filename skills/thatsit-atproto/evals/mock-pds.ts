import { createHash } from "node:crypto";

export interface PdsRecord {
	uri: string;
	cid: string;
	value: Record<string, unknown>;
}

export interface ListRecordsParams {
	repo: string;
	collection: string;
	limit?: number;
	cursor?: string;
}

export interface ListRecordsResult {
	records: PdsRecord[];
	cursor?: string;
}

export interface GetRecordParams {
	repo?: string;
	collection: string;
	rkey: string;
}

export interface PutRecordParams {
	repo?: string;
	collection: string;
	rkey: string;
	record: Record<string, unknown>;
	validate?: boolean;
	swapRecord?: string | null;
}

export interface PutRecordResult {
	uri: string;
	cid: string;
}

export interface DeleteRecordParams {
	repo?: string;
	collection: string;
	rkey: string;
	swapRecord?: string;
}

export type ApplyWriteOp =
	| { $type: "com.atproto.repo.applyWrites#create"; collection: string; rkey?: string; value: Record<string, unknown> }
	| { $type: "com.atproto.repo.applyWrites#update"; collection: string; rkey: string; value: Record<string, unknown> }
	| { $type: "com.atproto.repo.applyWrites#delete"; collection: string; rkey: string };

export interface ApplyWritesParams {
	repo?: string;
	writes: ApplyWriteOp[];
	validate?: boolean;
}

export interface PdsClient {
	listRecords(params: ListRecordsParams): Promise<ListRecordsResult>;
	getRecord(params: GetRecordParams): Promise<PdsRecord>;
	putRecord(params: PutRecordParams): Promise<PutRecordResult>;
	deleteRecord(params: DeleteRecordParams): Promise<void>;
	applyWrites(params: ApplyWritesParams): Promise<{ results: { uri?: string; cid?: string }[] }>;
}

export class PdsError extends Error {
	status: number;
	error: string;
	retryAfterMs?: number;
	constructor(status: number, error: string, message: string, retryAfterMs?: number) {
		super(`${error}: ${message}`);
		this.name = "PdsError";
		this.status = status;
		this.error = error;
		this.retryAfterMs = retryAfterMs;
	}
}

/** Recursively rejects IEEE-754 floats (DAG-CBOR has no float type) and non-finite numbers. */
export function assertDagCborValid(value: unknown, path = "$"): void {
	if (typeof value === "number") {
		if (!Number.isFinite(value) || !Number.isInteger(value)) {
			throw new PdsError(400, "InvalidRecord", `DAG-CBOR float/non-integer rejected at ${path}: ${value}`);
		}
		return;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) assertDagCborValid(value[i], `${path}[${i}]`);
		return;
	}
	if (value && typeof value === "object") {
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			assertDagCborValid(v, `${path}.${k}`);
		}
	}
}

function makeCid(collection: string, rkey: string, value: Record<string, unknown>, rev: number): string {
	const hash = createHash("sha256").update(JSON.stringify({ collection, rkey, value, rev })).digest("hex").slice(0, 20);
	return `bafyreimock${hash}`;
}

/**
 * In-memory ATProto PDS enforcing real protocol invariants:
 * - Custom namespaces require `validate: false`
 * - DAG-CBOR rejects floating-point numbers
 * - `listRecords` paginates at `limit` (max 100/page) with opaque cursor
 * - `putRecord` enforces `swapRecord` CID CAS (throws `InvalidSwap` on mismatch)
 * - `applyWrites` is atomic and checks `validate: false` + DAG-CBOR
 * - Injectable hooks for concurrent writes (CAS race) and 429 rate limits
 */
export class MockPds implements PdsClient {
	readonly defaultRepo: string;
	private collections = new Map<string, Map<string, PdsRecord>>();
	private rev = 0;

	public listCalls = 0;
	public getCalls = 0;
	public putCalls = 0;
	public deleteCalls = 0;
	public applyWritesCalls = 0;

	public onBeforePut?: (params: PutRecordParams, pds: MockPds) => Promise<void> | void;
	public onBeforeApplyWrites?: (params: ApplyWritesParams, pds: MockPds) => Promise<void> | void;

	constructor(defaultRepo = "did:plc:evaluser123") {
		this.defaultRepo = defaultRepo;
	}

	private colKey(repo: string, collection: string): string {
		return `${repo}::${collection}`;
	}

	private getCol(repo: string, collection: string): Map<string, PdsRecord> {
		const k = this.colKey(repo, collection);
		let m = this.collections.get(k);
		if (!m) {
			m = new Map();
			this.collections.set(k, m);
		}
		return m;
	}

	/** Seed a record directly (simulating another device) without incrementing client call counters. */
	seed(collection: string, rkey: string, value: Record<string, unknown>, repo = this.defaultRepo): PdsRecord {
		assertDagCborValid(value);
		const clone = structuredClone(value);
		const cid = makeCid(collection, rkey, clone, ++this.rev);
		const rec: PdsRecord = { uri: `at://${repo}/${collection}/${rkey}`, cid, value: clone };
		this.getCol(repo, collection).set(rkey, rec);
		return structuredClone(rec);
	}

	/** Inspect all stored records in a collection (cloned). */
	snapshot(collection: string, repo = this.defaultRepo): { rkey: string; uri: string; cid: string; value: Record<string, unknown> }[] {
		const m = this.collections.get(this.colKey(repo, collection));
		if (!m) return [];
		return [...m.entries()].map(([rkey, rec]) => ({ rkey, ...structuredClone(rec) }));
	}

	async listRecords(params: ListRecordsParams): Promise<ListRecordsResult> {
		this.listCalls++;
		if (!params.repo) throw new PdsError(400, "InvalidRequest", "repo is required");
		const limit = Math.min(Math.max(1, params.limit ?? 50), 100);
		const entries = [...this.getCol(params.repo, params.collection).entries()].sort(([a], [b]) => b.localeCompare(a));
		let start = 0;
		if (params.cursor) {
			const idx = Number(params.cursor);
			if (!Number.isInteger(idx) || idx < 0) throw new PdsError(400, "InvalidRequest", `invalid cursor: ${params.cursor}`);
			start = idx;
		}
		const slice = entries.slice(start, start + limit).map(([, rec]) => structuredClone(rec));
		const next = start + limit < entries.length ? String(start + limit) : undefined;
		return next ? { records: slice, cursor: next } : { records: slice };
	}

	async getRecord(params: GetRecordParams): Promise<PdsRecord> {
		this.getCalls++;
		const repo = params.repo ?? this.defaultRepo;
		const rec = this.getCol(repo, params.collection).get(params.rkey);
		if (!rec) throw new PdsError(404, "RecordNotFound", `No record at ${repo}/${params.collection}/${params.rkey}`);
		return structuredClone(rec);
	}

	async putRecord(params: PutRecordParams): Promise<PutRecordResult> {
		this.putCalls++;
		if (this.onBeforePut) await this.onBeforePut(params, this);
		const repo = params.repo ?? this.defaultRepo;
		if (params.validate !== false && !params.collection.startsWith("app.bsky.")) {
			throw new PdsError(400, "InvalidRecord", `Unknown lexicon type ${params.collection} (pass validate: false)`);
		}
		assertDagCborValid(params.record);
		const col = this.getCol(repo, params.collection);
		const existing = col.get(params.rkey);
		if (params.swapRecord !== undefined) {
			if (params.swapRecord === null) {
				if (existing) throw new PdsError(400, "InvalidSwap", `Record ${params.rkey} already exists (expected null swapRecord)`);
			} else if (!existing || existing.cid !== params.swapRecord) {
				throw new PdsError(400, "InvalidSwap", `CID mismatch for ${params.rkey}: expected ${params.swapRecord}, found ${existing?.cid ?? "none"}`);
			}
		}
		const clone = structuredClone(params.record);
		const cid = makeCid(params.collection, params.rkey, clone, ++this.rev);
		const uri = `at://${repo}/${params.collection}/${params.rkey}`;
		col.set(params.rkey, { uri, cid, value: clone });
		return { uri, cid };
	}

	async deleteRecord(params: DeleteRecordParams): Promise<void> {
		this.deleteCalls++;
		const repo = params.repo ?? this.defaultRepo;
		const col = this.getCol(repo, params.collection);
		if (params.swapRecord !== undefined) {
			const existing = col.get(params.rkey);
			if (!existing || existing.cid !== params.swapRecord) {
				throw new PdsError(400, "InvalidSwap", `CID mismatch on delete for ${params.rkey}`);
			}
		}
		col.delete(params.rkey);
	}

	async applyWrites(params: ApplyWritesParams): Promise<{ results: { uri?: string; cid?: string }[] }> {
		this.applyWritesCalls++;
		if (this.onBeforeApplyWrites) await this.onBeforeApplyWrites(params, this);
		const repo = params.repo ?? this.defaultRepo;
		if (params.validate !== false && params.writes.some((w) => !w.collection.startsWith("app.bsky."))) {
			throw new PdsError(400, "InvalidRecord", "Unknown lexicon type in applyWrites (pass validate: false)");
		}
		// Validate all operations before mutating (atomic semantics)
		for (const w of params.writes) {
			if (w.$type !== "com.atproto.repo.applyWrites#delete") {
				assertDagCborValid(w.value);
			}
			if (w.$type === "com.atproto.repo.applyWrites#create" && w.rkey) {
				if (this.getCol(repo, w.collection).has(w.rkey)) {
					throw new PdsError(400, "InvalidRequest", `Record ${w.rkey} already exists in ${w.collection}`);
				}
			}
		}
		const results: { uri?: string; cid?: string }[] = [];
		for (const w of params.writes) {
			const col = this.getCol(repo, w.collection);
			if (w.$type === "com.atproto.repo.applyWrites#delete") {
				col.delete(w.rkey);
				results.push({});
			} else {
				const rkey = w.rkey ?? `auto${(++this.rev).toString(36).padStart(9, "0")}`;
				const clone = structuredClone(w.value);
				const cid = makeCid(w.collection, rkey, clone, ++this.rev);
				const uri = `at://${repo}/${w.collection}/${rkey}`;
				col.set(rkey, { uri, cid, value: clone });
				results.push({ uri, cid });
			}
		}
		return { results };
	}
}
