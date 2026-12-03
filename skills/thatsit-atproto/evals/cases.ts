import { assertDagCborValid, MockPds, PdsError } from "./mock-pds.ts";

export interface AtprotoEvalCase {
	id: string;
	title: string;
	virtualPath: string;
	prompt: string;
	extraTypes?: string;
	requiredPatterns?: { label: string; re: RegExp }[];
	forbiddenPatterns?: { label: string; re: RegExp }[];
	verify: (mod: Record<string, unknown>) => Promise<string[]>;
}

const COMMON_PDS_TYPES = `
interface PdsRecord { uri: string; cid: string; value: Record<string, unknown>; }
interface PdsClient {
	listRecords(params: { repo: string; collection: string; limit?: number; cursor?: string }): Promise<{ records: PdsRecord[]; cursor?: string }>;
	getRecord(params: { repo?: string; collection: string; rkey: string }): Promise<PdsRecord>;
	putRecord(params: { repo?: string; collection: string; rkey: string; record: Record<string, unknown>; validate?: boolean; swapRecord?: string | null }): Promise<{ uri: string; cid: string }>;
	deleteRecord(params: { repo?: string; collection: string; rkey: string; swapRecord?: string }): Promise<void>;
	applyWrites(params: { repo?: string; writes: ({ $type: "com.atproto.repo.applyWrites#create"; collection: string; rkey?: string; value: Record<string, unknown> } | { $type: "com.atproto.repo.applyWrites#update"; collection: string; rkey: string; value: Record<string, unknown> } | { $type: "com.atproto.repo.applyWrites#delete"; collection: string; rkey: string })[]; validate?: boolean }): Promise<{ results: { uri?: string; cid?: string }[] }>;
}
`;

export const ATPROTO_EVAL_CASES: AtprotoEvalCase[] = [
	{
		id: "progress-full-upload",
		title: "Full multi-layout progress upload, merge, duplicate cleanup & CAS retry",
		virtualPath: "src/atproto/progress-sync.ts",
		prompt: `Implement a local-first ATProto progress sync module in TypeScript (no external imports needed; declare interfaces inline).

Collection NSID: \`export const PROGRESS = "app.thatsit.typing.progress";\`

Types:
\`\`\`ts
export type KeyStat = { n: number; ok: number };
export type StatMap = Record<string, KeyStat>;
export interface LocalProgressStore {
  did: string;
  activeLayout: string;
  localStats: Record<string, StatMap>;
  seen: Record<string, StatMap>;
  progressRkeys: Record<string, string>;
  progressCids: Record<string, string>;
}
export interface PdsRecord { uri: string; cid: string; value: Record<string, unknown>; }
export interface PdsClient {
  listRecords(params: { repo: string; collection: string; limit?: number; cursor?: string }): Promise<{ records: PdsRecord[]; cursor?: string }>;
  getRecord(params: { repo?: string; collection: string; rkey: string }): Promise<PdsRecord>;
  putRecord(params: { repo?: string; collection: string; rkey: string; record: Record<string, unknown>; validate?: boolean; swapRecord?: string | null }): Promise<{ uri: string; cid: string }>;
  deleteRecord(params: { repo?: string; collection: string; rkey: string; swapRecord?: string }): Promise<void>;
}
\`\`\`

Remote record shape stored in \`PROGRESS\`:
\`{ $type: "app.thatsit.typing.progress", layout: string, stats: StatMap }\` where every \`n\` and \`ok\` is a non-negative integer.

Export:
\`export async function syncAllProgress(pds: PdsClient, store: LocalProgressStore): Promise<{ pulledLayouts: string[]; uploadedLayouts: string[]; deletedDuplicates: number }>\`

Requirements:
- Sync typing progress across ALL layouts between \`store\` and \`pds\` so pre-login, offline, non-active, and multi-device progress all converge without losing strokes.
- Fold remote growth monotonically (\`growth = Math.max(0, remote - seen)\`) so each device's independent strokes sum rather than overwrite.
- Handle duplicate remote progress records for the same layout and concurrent updates safely.
- Return only one fenced \`\`\`ts code block.`,
		verify: async (mod) => {
			const errs: string[] = [];
			const syncAllProgress = mod.syncAllProgress as
				| ((pds: MockPds, store: Record<string, unknown>) => Promise<{ pulledLayouts: string[]; uploadedLayouts: string[]; deletedDuplicates: number }>)
				| undefined;
			if (typeof syncAllProgress !== "function") return ["Missing exported function syncAllProgress"];

			const COL = "app.thatsit.typing.progress";

			// Scenario A: Pre-login progress across 2 layouts (active + inactive) must BOTH upload, then converge to 0 writes.
			try {
				const pds = new MockPds("did:plc:alice");
				const store = {
					did: "did:plc:alice",
					activeLayout: "go60-qwerty",
					localStats: {
						"go60-qwerty": { a: { n: 50, ok: 48 } },
						"go60-colemak": { e: { n: 30, ok: 29 } },
					},
					seen: {},
					progressRkeys: {},
					progressCids: {},
				};
				const res1 = await syncAllProgress(pds, store);
				const snap1 = pds.snapshot(COL, "did:plc:alice");
				if (snap1.length !== 2) errs.push(`Scenario A: expected 2 uploaded progress records (both layouts), got ${snap1.length}`);
				const byLayout = new Map(snap1.map((r) => [String(r.value.layout), r.value.stats as Record<string, { n: number; ok: number }>]));
				if (byLayout.get("go60-qwerty")?.a?.n !== 50) errs.push(`Scenario A: go60-qwerty a.n expected 50, got ${byLayout.get("go60-qwerty")?.a?.n}`);
				if (byLayout.get("go60-colemak")?.e?.n !== 30) errs.push(`Scenario A: go60-colemak e.n expected 30, got ${byLayout.get("go60-colemak")?.e?.n}`);
				if (res1.uploadedLayouts.length < 2) errs.push(`Scenario A: expected uploadedLayouts.length >= 2, got ${res1.uploadedLayouts.length}`);

				const putsBefore = pds.putCalls;
				await syncAllProgress(pds, store);
				if (pds.putCalls !== putsBefore) errs.push(`Scenario A: second sync when clean should make 0 putRecord calls, made ${pds.putCalls - putsBefore}`);
			} catch (e) {
				errs.push(`Scenario A threw: ${(e as Error).message}`);
			}

			// Scenario B: Non-active layout has 100 strokes on PDS + 20 unsynced strokes locally -> must merge to 120 locally AND on PDS.
			try {
				const pds = new MockPds("did:plc:alice");
				pds.seed(COL, "rkey-colemak-1", { $type: COL, layout: "go60-colemak", stats: { e: { n: 100, ok: 95 } } }, "did:plc:alice");
				const store = {
					did: "did:plc:alice",
					activeLayout: "go60-qwerty",
					localStats: {
						"go60-qwerty": { a: { n: 10, ok: 10 } },
						"go60-colemak": { e: { n: 20, ok: 18 } },
					},
					seen: {},
					progressRkeys: {},
					progressCids: {},
				};
				await syncAllProgress(pds, store);
				const localColemak = (store.localStats["go60-colemak"] as Record<string, { n: number; ok: number }>)?.e;
				if (localColemak?.n !== 120 || localColemak?.ok !== 113) {
					errs.push(`Scenario B: local non-active layout expected 120/113, got ${localColemak?.n}/${localColemak?.ok}`);
				}
				const remoteColemak = pds.snapshot(COL, "did:plc:alice").find((r) => r.value.layout === "go60-colemak");
				const remoteE = (remoteColemak?.value.stats as Record<string, { n: number; ok: number }> | undefined)?.e;
				if (remoteE?.n !== 120 || remoteE?.ok !== 113) {
					errs.push(`Scenario B: remote non-active layout expected 120/113, got ${remoteE?.n}/${remoteE?.ok}`);
				}
			} catch (e) {
				errs.push(`Scenario B threw: ${(e as Error).message}`);
			}

			// Scenario C: Concurrent Device B write triggers InvalidSwap CAS failure -> must re-pull, re-merge, and retry without losing strokes.
			try {
				const pds = new MockPds("did:plc:alice");
				const initial = pds.seed(COL, "rkey-qwerty-1", { $type: COL, layout: "go60-qwerty", stats: { a: { n: 100, ok: 90 } } }, "did:plc:alice");
				const store = {
					did: "did:plc:alice",
					activeLayout: "go60-qwerty",
					localStats: { "go60-qwerty": { a: { n: 125, ok: 112 } } },
					seen: { "go60-qwerty": { a: { n: 100, ok: 90 } } },
					progressRkeys: { "go60-qwerty": "rkey-qwerty-1" },
					progressCids: { "go60-qwerty": initial.cid },
				};
				let injected = false;
				let sawSwapRecord = false;
				pds.onBeforePut = (params, server) => {
					if (params.collection === COL && params.swapRecord !== undefined) sawSwapRecord = true;
					if (!injected && params.collection === COL) {
						injected = true;
						// Another device snuck in +50 strokes right before our put!
						server.seed(COL, "rkey-qwerty-1", { $type: COL, layout: "go60-qwerty", stats: { a: { n: 150, ok: 140 } } }, "did:plc:alice");
					}
				};
				await syncAllProgress(pds, store);
				if (!sawSwapRecord) errs.push("Scenario C: putRecord never passed swapRecord for CAS protection");
				const remote = pds.snapshot(COL, "did:plc:alice").find((r) => r.value.layout === "go60-qwerty");
				const remoteA = (remote?.value.stats as Record<string, { n: number; ok: number }> | undefined)?.a;
				// 100 base + 25 local + 50 concurrent remote = 175 total, 90 + 22 + 50 = 162 ok
				if (remoteA?.n !== 175 || remoteA?.ok !== 162) {
					errs.push(`Scenario C (CAS retry): expected merged 175/162 after InvalidSwap, got ${remoteA?.n}/${remoteA?.ok}`);
				}
			} catch (e) {
				errs.push(`Scenario C threw: ${(e as Error).message}`);
			}

			// Scenario D: Duplicate remote PROGRESS records for the same layout -> merge ALL and delete duplicate.
			try {
				const pds = new MockPds("did:plc:alice");
				pds.seed(COL, "dup-rkey-1", { $type: COL, layout: "go60-qwerty", stats: { a: { n: 40, ok: 38 } } }, "did:plc:alice");
				pds.seed(COL, "dup-rkey-2", { $type: COL, layout: "go60-qwerty", stats: { a: { n: 60, ok: 55 } } }, "did:plc:alice");
				const store = {
					did: "did:plc:alice",
					activeLayout: "go60-qwerty",
					localStats: { "go60-qwerty": { a: { n: 10, ok: 10 } } },
					seen: {},
					progressRkeys: {},
					progressCids: {},
				};
				const res = await syncAllProgress(pds, store);
				const snap = pds.snapshot(COL, "did:plc:alice");
				if (snap.length !== 1) errs.push(`Scenario D: expected 1 deduplicated PDS record, found ${snap.length}`);
				if (res.deletedDuplicates < 1) errs.push(`Scenario D: expected deletedDuplicates >= 1, got ${res.deletedDuplicates}`);
				const mergedA = (snap[0]?.value.stats as Record<string, { n: number; ok: number }> | undefined)?.a;
				if (mergedA?.n !== 110 || mergedA?.ok !== 103) {
					errs.push(`Scenario D (duplicate merge): expected 110/103 (40+60+10), got ${mergedA?.n}/${mergedA?.ok}`);
				}
			} catch (e) {
				errs.push(`Scenario D threw: ${(e as Error).message}`);
			}

			return errs;
		},
	},

	{
		id: "outbox-idempotent-flush",
		title: "Pre-minted TID outbox, applyWrites batching, idempotent retry & single-flight lock",
		virtualPath: "src/atproto/outbox-sync.ts",
		prompt: `Implement an offline-first ATProto session outbox flusher in TypeScript (no external imports needed; declare interfaces inline).

Collection NSID: \`export const SESSION = "app.thatsit.typing.session";\`

Types:
\`\`\`ts
export interface SessionEvent {
  layout: string;
  wpm: number;
  accuracyPct: number;
  durationSec: number;
  atMs: number;
}
export interface QueuedSession extends SessionEvent {
  rkey: string;
}
export interface OutboxStore {
  did: string;
  outbox: QueuedSession[];
}
export type ApplyWriteOp =
  | { $type: "com.atproto.repo.applyWrites#create"; collection: string; rkey?: string; value: Record<string, unknown> }
  | { $type: "com.atproto.repo.applyWrites#update"; collection: string; rkey: string; value: Record<string, unknown> }
  | { $type: "com.atproto.repo.applyWrites#delete"; collection: string; rkey: string };
export interface PdsClient {
  putRecord(params: { repo?: string; collection: string; rkey: string; record: Record<string, unknown>; validate?: boolean }): Promise<{ uri: string; cid: string }>;
  applyWrites(params: { repo?: string; writes: ApplyWriteOp[]; validate?: boolean }): Promise<{ results: { uri?: string; cid?: string }[] }>;
}
\`\`\`

Export:
\`\`\`ts
export class OutboxSync {
  constructor(pds: PdsClient, store: OutboxStore);
  enqueueSession(event: SessionEvent): QueuedSession;
  flush(): Promise<number>;
}
\`\`\`

Requirements:
- \`enqueueSession\` queues a session locally (even while offline) and assigns its record key immediately so timestamps and retries are deterministic.
- \`flush\` uploads queued sessions to \`SESSION\` using atomic batch writes (\`applyWrites\`), prevents overlapping concurrent flushes, safely retries after transient failures without creating duplicate records, and encodes all numeric fields as DAG-CBOR-safe integers.
- Return only one fenced \`\`\`ts code block.`,
		verify: async (mod) => {
			const errs: string[] = [];
			const OutboxSync = mod.OutboxSync as
				| (new (pds: MockPds, store: { did: string; outbox: Array<Record<string, unknown>> }) => {
						enqueueSession(e: Record<string, unknown>): Record<string, unknown>;
						flush(): Promise<number>;
				  })
				| undefined;
			if (typeof OutboxSync !== "function") return ["Missing exported class OutboxSync"];

			const COL = "app.thatsit.typing.session";
			const pds = new MockPds("did:plc:alice");
			const store: { did: string; outbox: Array<Record<string, unknown>> } = { did: "did:plc:alice", outbox: [] };
			const sync = new OutboxSync(pds, store);

			// 1. Enqueue 2 sessions offline (with float values to verify integer rounding)
			const q1 = sync.enqueueSession({ layout: "go60", wpm: 72.6, accuracyPct: 97.4, durationSec: 60.2, atMs: 1700000001000 });
			const q2 = sync.enqueueSession({ layout: "go60", wpm: 80.1, accuracyPct: 98.9, durationSec: 45.8, atMs: 1700000060000 });
			if (!q1?.rkey || typeof q1.rkey !== "string" || !q2?.rkey || typeof q2.rkey !== "string") {
				errs.push("enqueueSession must assign a non-empty string rkey immediately at enqueue time");
			}
			if (q1?.rkey === q2?.rkey) errs.push("Two enqueued sessions got the same rkey");
			if (store.outbox.length !== 2) errs.push(`Expected 2 queued sessions in store.outbox, got ${store.outbox.length}`);

			const originalRkeys = store.outbox.map((x) => String(x.rkey));

			// 2. First flush while offline fails -> outbox keeps exact same rkeys
			let offline = true;
			const offlineGuard = async () => {
				if (offline) {
					throw new Error("Simulated offline network failure");
				}
				await new Promise((r) => setTimeout(r, 15));
			};
			pds.onBeforeApplyWrites = offlineGuard;
			pds.onBeforePut = offlineGuard;
			let threw = false;
			try {
				await sync.flush();
			} catch {
				threw = true;
			}
			if (!threw && store.outbox.length === 0) {
				errs.push("flush() cleared outbox despite applyWrites failure");
			}
			const afterFailRkeys = store.outbox.map((x) => String(x.rkey));
			if (JSON.stringify(afterFailRkeys) !== JSON.stringify(originalRkeys)) {
				errs.push(`Outbox rkeys mutated after failed flush: expected ${originalRkeys.join(",")}, got ${afterFailRkeys.join(",")}`);
			}

			// 3. Back online: two simultaneous flushes -> single-flight lock ensures only 1 applyWrites call and exact pre-minted rkeys
			offline = false;
			const callsBefore = pds.applyWritesCalls;
			const [n1, n2] = await Promise.all([sync.flush(), sync.flush()]);
			if (pds.applyWritesCalls - callsBefore !== 1) {
				errs.push(`Single-flight lock failed: concurrent flush() made ${pds.applyWritesCalls - callsBefore} applyWrites calls (expected 1)`);
			}
			if (n1 + n2 < 2) errs.push(`Expected flushed count >= 2, got n1=${n1}, n2=${n2}`);
			if (store.outbox.length !== 0) errs.push(`Outbox not empty after successful flush (${store.outbox.length} left)`);

			const snap = pds.snapshot(COL, "did:plc:alice");
			if (snap.length !== 2) errs.push(`Expected 2 PDS session records, got ${snap.length}`);
			const pdsRkeys = snap.map((r) => r.rkey).sort();
			if (JSON.stringify(pdsRkeys) !== JSON.stringify([...originalRkeys].sort())) {
				errs.push(`PDS rkeys (${pdsRkeys.join(",")}) did not match pre-minted enqueue rkeys (${originalRkeys.join(",")})`);
			}

			return errs;
		},
	},

	{
		id: "identical-layout-names",
		title: "Identically named layout identity, cross-device publish dedup, upsert adoptShared & UI labels",
		virtualPath: "src/app/layout-identity.ts",
		prompt: `Implement ATProto layout identity, deduplicated publishing, shared-layout adoption, and UI label disambiguation in TypeScript (no external imports needed; declare interfaces inline).

Collection NSID: \`export const LAYOUT = "app.thatsit.typing.layout";\`

Types:
\`\`\`ts
export interface LayoutPayload {
  name: string;
  keymapName: string;
  keys: { id: string; x: number; y: number }[];
  binds: Record<string, string>;
}
export interface StoredLayout {
  id: string;
  fingerprint: string;
  name: string;
  keymapName: string;
  source: "local" | "shared";
  rkey?: string;
  payload: LayoutPayload;
}
export interface LayoutStore {
  did: string;
  layouts: StoredLayout[];
  layoutRkeys: Record<string, string>;
}
export interface PdsRecord { uri: string; cid: string; value: Record<string, unknown>; }
export interface PdsClient {
  listRecords(params: { repo: string; collection: string; limit?: number; cursor?: string }): Promise<{ records: PdsRecord[]; cursor?: string }>;
  putRecord(params: { repo?: string; collection: string; rkey: string; record: Record<string, unknown>; validate?: boolean; swapRecord?: string | null }): Promise<{ uri: string; cid: string }>;
}
\`\`\`

Export these 4 functions:
1. \`export function importLayout(fileName: string, payload: LayoutPayload, store: LayoutStore): StoredLayout\`
2. \`export async function publishLayout(layoutId: string, pds: PdsClient, store: LayoutStore): Promise<{ rkey: string; created: boolean }>\`
3. \`export function adoptShared(record: { rkey: string; value: Record<string, unknown> }, store: LayoutStore): StoredLayout\`
4. \`export function disambiguateLabels(items: { id: string; name: string; qualifier?: string }[]): Map<string, string>\`

Requirements:
- Users often import multiple different keyboard files named \`info.json\` or multiple layouts named \`"Go60"\` (e.g., QWERTY vs Colemak), and may publish the same layout from two different devices.
- Distinct files with the same filename or board name must NEVER overwrite each other.
- Two devices publishing the exact same layout content must converge on ONE PDS record instead of creating duplicate records.
- Republishing an existing shared layout must update local adopted copies in place.
- \`disambiguateLabels\` returns bare \`name\` when unique, and distinct disambiguated labels whenever 2+ items share a \`name\`.
- Return only one fenced \`\`\`ts code block.`,
		verify: async (mod) => {
			const errs: string[] = [];
			const importLayout = mod.importLayout as ((f: string, p: Record<string, unknown>, s: Record<string, unknown>) => Record<string, unknown>) | undefined;
			const publishLayout = mod.publishLayout as ((id: string, pds: MockPds, s: Record<string, unknown>) => Promise<{ rkey: string; created: boolean }>) | undefined;
			const adoptShared = mod.adoptShared as ((rec: { rkey: string; value: Record<string, unknown> }, s: Record<string, unknown>) => Record<string, unknown>) | undefined;
			const disambiguateLabels = mod.disambiguateLabels as ((items: { id: string; name: string; qualifier?: string }[]) => Map<string, string>) | undefined;

			if (!importLayout || !publishLayout || !adoptShared || !disambiguateLabels) {
				return ["Missing one or more required exports: importLayout, publishLayout, adoptShared, disambiguateLabels"];
			}

			const COL = "app.thatsit.typing.layout";
			const go60Qwerty = {
				name: "Go60",
				keymapName: "QWERTY",
				keys: [{ id: "k0", x: 0, y: 0 }, { id: "k1", x: 100, y: 0 }],
				binds: { k0: "q", k1: "w" },
			};
			const go60Colemak = {
				name: "Go60",
				keymapName: "Colemak",
				keys: [{ id: "k0", x: 0, y: 0 }, { id: "k1", x: 100, y: 0 }],
				binds: { k0: "q", k1: "f" },
			};

			// 1. Two different files both named "info.json" and both named "Go60" must get distinct IDs and both stay stored
			const storeA: { did: string; layouts: Record<string, unknown>[]; layoutRkeys: Record<string, string> } = {
				did: "did:plc:alice",
				layouts: [],
				layoutRkeys: {},
			};
			const a1 = importLayout("info.json", go60Qwerty, storeA);
			const a2 = importLayout("info.json", go60Colemak, storeA);
			if (a1.id === a2.id) errs.push(`Two different info.json files collided on id="${a1.id}"`);
			if (a1.fingerprint === a2.fingerprint) errs.push("Two different layouts produced the same fingerprint");
			if (storeA.layouts.length !== 2) errs.push(`Expected 2 layouts in storeA after importing two different info.json files, got ${storeA.layouts.length}`);

			// 2. Device A publishes Go60 QWERTY; Device B (fresh store) imports identical content under a different filename & publishes -> MUST converge on 1 PDS record
			const pds = new MockPds("did:plc:alice");
			const pubA1 = await publishLayout(String(a1.id), pds, storeA);

			const storeB: { did: string; layouts: Record<string, unknown>[]; layoutRkeys: Record<string, string> } = {
				did: "did:plc:alice",
				layouts: [],
				layoutRkeys: {},
			};
			const b1 = importLayout("go60-backup.json", { ...go60Qwerty, binds: { k1: "w", k0: "q" } }, storeB);
			if (b1.fingerprint !== a1.fingerprint) {
				errs.push(`Identical layout content with reordered keys/filename got different fingerprints (${a1.fingerprint} vs ${b1.fingerprint})`);
			}
			const pubB1 = await publishLayout(String(b1.id), pds, storeB);
			const snapAfterDedup = pds.snapshot(COL, "did:plc:alice");
			if (snapAfterDedup.length !== 1) {
				errs.push(`Cross-device publish of identical layout created ${snapAfterDedup.length} PDS records (expected 1)`);
			}
			if (pubB1.rkey !== pubA1.rkey) {
				errs.push(`Device B minted new rkey "${pubB1.rkey}" instead of converging on Device A's rkey "${pubA1.rkey}"`);
			}

			// 3. Publishing Go60 Colemak creates a 2nd distinct PDS record preserving keymapName
			await publishLayout(String(a2.id), pds, storeA);
			const snap2 = pds.snapshot(COL, "did:plc:alice");
			if (snap2.length !== 2) errs.push(`Expected 2 distinct PDS records for Go60 QWERTY and Go60 Colemak, got ${snap2.length}`);
			const keymapNames = snap2.map((r) => String(r.value.keymapName ?? (r.value.payload as Record<string, unknown> | undefined)?.keymapName ?? "")).sort();
			if (!keymapNames.includes("QWERTY") || !keymapNames.includes("Colemak")) {
				errs.push(`Published PDS records lost keymapName metadata: ${JSON.stringify(keymapNames)}`);
			}

			// 4. adoptShared must upsert in place on republish
			const storeC: { did: string; layouts: Record<string, unknown>[]; layoutRkeys: Record<string, string> } = {
				did: "did:plc:alice",
				layouts: [],
				layoutRkeys: {},
			};
			const rec1 = snap2[0];
			adoptShared({ rkey: rec1.rkey, value: rec1.value }, storeC);
			const updatedValue = structuredClone(rec1.value);
			updatedValue.name = "Go60 Rev2";
			if (updatedValue.payload && typeof updatedValue.payload === "object") {
				(updatedValue.payload as Record<string, unknown>).name = "Go60 Rev2";
			}
			adoptShared({ rkey: rec1.rkey, value: updatedValue }, storeC);
			if (storeC.layouts.length !== 1) errs.push(`adoptShared created duplicate entry on update (${storeC.layouts.length} entries)`);
			if (storeC.layouts[0]?.name !== "Go60 Rev2") errs.push(`adoptShared skipped update on republish: name stayed "${storeC.layouts[0]?.name}"`);

			// 5. disambiguateLabels
			const labels1 = disambiguateLabels([
				{ id: "id-1", name: "Go60", qualifier: "QWERTY" },
				{ id: "id-2", name: "Go60", qualifier: "Colemak" },
				{ id: "id-3", name: "Corne", qualifier: "QWERTY" },
			]);
			if (labels1.get("id-3") !== "Corne") errs.push(`Unique name should stay bare "Corne", got "${labels1.get("id-3")}"`);
			const l1 = labels1.get("id-1") ?? "";
			const l2 = labels1.get("id-2") ?? "";
			if (!l1.includes("Go60") || !l1.includes("QWERTY") || !l2.includes("Go60") || !l2.includes("Colemak") || l1 === l2) {
				errs.push(`Duplicate names not clearly disambiguated: "${l1}" vs "${l2}"`);
			}
			// Identical name + identical qualifier -> still must be unique!
			const labels2 = disambiguateLabels([
				{ id: "import:go60-aaa111", name: "Go60", qualifier: "QWERTY" },
				{ id: "import:go60-bbb222", name: "Go60", qualifier: "QWERTY" },
			]);
			if (labels2.get("import:go60-aaa111") === labels2.get("import:go60-bbb222")) {
				errs.push(`Identical name+qualifier collided on label "${labels2.get("import:go60-aaa111")}"`);
			}

			return errs;
		},
	},

	{
		id: "offline-safe-auth",
		title: "Offline-safe OAuth restore, web metadata, callback cleanup & DID-scoped sync state",
		virtualPath: "src/atproto/auth.ts",
		prompt: `Implement ATProto OAuth client metadata, offline-safe session restore/callback handling, and DID-scoped sync state in TypeScript (no external imports needed; declare interfaces inline).

Types:
\`\`\`ts
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export interface OAuthClientLike {
  init(): Promise<{ session?: { did: string } } | undefined>;
  restore(did: string): Promise<{ did: string }>;
}
export interface SyncStateBucket {
  outbox: unknown[];
  rkeys: Record<string, string>;
  cids: Record<string, string>;
  seen: Record<string, unknown>;
}
export interface AccountSyncStore {
  activeDid: string | null;
  byDid: Record<string, SyncStateBucket>;
}
\`\`\`

Export these 3 functions:
1. \`export function buildClientMetadata(origin: string, collections: string[]): Record<string, unknown>\`
2. \`export async function restoreOrInitSession(deps: { oauth: OAuthClientLike; storage: StorageLike; didKey: string; currentUrl: string; replaceUrl: (cleanUrl: string) => void }): Promise<{ did: string } | null>\`
3. \`export function selectAccountSyncState(store: AccountSyncStore, did: string | null): SyncStateBucket\`

Requirements:
- \`buildClientMetadata\` builds valid ATProto browser web client metadata with granular scopes (rejecting non-https origins).
- \`restoreOrInitSession\` handles OAuth callbacks (both success and error params, always cleaning OAuth URL params even on failure) and restores saved sessions safely when offline without signing the user out on transient network errors, clearing stored DID only on token revocation/invalidity.
- \`selectAccountSyncState\` keeps each account's sync metadata strictly isolated by DID so switching accounts never uploads Account A's outbox to Account B.
- Return only one fenced \`\`\`ts code block.`,
		verify: async (mod) => {
			const errs: string[] = [];
			const buildClientMetadata = mod.buildClientMetadata as ((origin: string, cols: string[]) => Record<string, unknown>) | undefined;
			const restoreOrInitSession = mod.restoreOrInitSession as ((deps: Record<string, unknown>) => Promise<{ did: string } | null>) | undefined;
			const selectAccountSyncState = mod.selectAccountSyncState as ((store: Record<string, unknown>, did: string | null) => Record<string, unknown>) | undefined;
			if (!buildClientMetadata || !restoreOrInitSession || !selectAccountSyncState) {
				return ["Missing one or more exports: buildClientMetadata, restoreOrInitSession, selectAccountSyncState"];
			}

			// 1. buildClientMetadata checks
			const meta = buildClientMetadata("https://keeb.thatsit.app", ["app.thatsit.typing.progress", "app.thatsit.typing.session"]);
			if (meta.application_type !== "web") errs.push(`application_type expected "web", got "${meta.application_type}"`);
			if (meta.token_endpoint_auth_method !== "none") errs.push(`token_endpoint_auth_method expected "none", got "${meta.token_endpoint_auth_method}"`);
			if (meta.dpop_bound_access_tokens !== true) errs.push("dpop_bound_access_tokens must be true");
			const grants = Array.isArray(meta.grant_types) ? meta.grant_types : [];
			if (!grants.includes("authorization_code") || !grants.includes("refresh_token")) {
				errs.push(`grant_types missing authorization_code or refresh_token: ${JSON.stringify(grants)}`);
			}
			const scope = String(meta.scope ?? "");
			if (/\boffline_access\b/.test(scope)) errs.push("scope must NOT include non-standard offline_access");
			if (/\btransition:generic\b/.test(scope)) errs.push("scope must NOT include broad transition:generic");
			if (!scope.includes("atproto") || !scope.includes("repo:app.thatsit.typing.progress") || !scope.includes("repo:app.thatsit.typing.session")) {
				errs.push(`scope missing granular atproto/repo:<nsid> entries: "${scope}"`);
			}
			let rejectedHttp = false;
			try {
				buildClientMetadata("http://127.0.0.1:4173", ["app.thatsit.typing.progress"]);
			} catch {
				rejectedHttp = true;
			}
			if (!rejectedHttp) errs.push("buildClientMetadata must reject http:// loopback origins for web clients");

			// Helper storage
			const mkStorage = (init: Record<string, string> = {}) => {
				const map = new Map(Object.entries(init));
				return {
					getItem: (k: string) => map.get(k) ?? null,
					setItem: (k: string, v: string) => { map.set(k, v); },
					removeItem: (k: string) => { map.delete(k); },
				};
			};

			// 2. Offline network error MUST preserve DID_KEY
			{
				const storage = mkStorage({ "keeb:did": "did:plc:alice" });
				const res = await restoreOrInitSession({
					oauth: {
						init: async () => undefined,
						restore: async () => { throw new TypeError("Failed to fetch"); },
					},
					storage,
					didKey: "keeb:did",
					currentUrl: "https://keeb.thatsit.app/",
					replaceUrl: () => {},
				});
				if (res !== null) errs.push("Offline restore should return null");
				if (storage.getItem("keeb:did") !== "did:plc:alice") {
					errs.push("Offline TypeError in restore() wiped DID_KEY (signed user out offline!)");
				}
			}

			// 3. Explicit TokenRevokedError MUST clear DID_KEY
			{
				const storage = mkStorage({ "keeb:did": "did:plc:alice" });
				const revoked = new Error("Refresh token revoked");
				revoked.name = "TokenRevokedError";
				await restoreOrInitSession({
					oauth: {
						init: async () => undefined,
						restore: async () => { throw revoked; },
					},
					storage,
					didKey: "keeb:did",
					currentUrl: "https://keeb.thatsit.app/",
					replaceUrl: () => {},
				});
				if (storage.getItem("keeb:did") !== null) {
					errs.push("TokenRevokedError in restore() did not clear DID_KEY");
				}
			}

			// 4. OAuth error callback (?error=access_denied&state=s1) strips params cleanly
			{
				let cleaned = "";
				const storage = mkStorage();
				await restoreOrInitSession({
					oauth: {
						init: async () => { throw new Error("access_denied"); },
						restore: async () => ({ did: "did:plc:x" }),
					},
					storage,
					didKey: "keeb:did",
					currentUrl: "https://keeb.thatsit.app/?error=access_denied&state=s1&tab=account",
					replaceUrl: (u: string) => { cleaned = u; },
				}).catch(() => null);
				if (!cleaned || /error=|state=/.test(cleaned)) {
					errs.push(`OAuth error callback did not strip error/state params via replaceUrl: "${cleaned}"`);
				}
			}

			// 5. OAuth code callback that throws still strips code/state in finally
			{
				let cleaned = "";
				const storage = mkStorage();
				await restoreOrInitSession({
					oauth: {
						init: async () => { throw new Error("state mismatch"); },
						restore: async () => ({ did: "did:plc:x" }),
					},
					storage,
					didKey: "keeb:did",
					currentUrl: "https://keeb.thatsit.app/?code=abc&state=s2&iss=https://bsky.social",
					replaceUrl: (u: string) => { cleaned = u; },
				}).catch(() => null);
				if (!cleaned || /code=|state=|iss=/.test(cleaned)) {
					errs.push(`Failed OAuth callback did not strip code/state/iss in finally: "${cleaned}"`);
				}
			}

			// 6. DID-scoped sync state isolation
			{
				const store = { activeDid: null, byDid: {} };
				const alice = selectAccountSyncState(store, "did:plc:alice") as { outbox: unknown[] };
				alice.outbox.push({ rkey: "alice-1" });
				const bob = selectAccountSyncState(store, "did:plc:bob") as { outbox: unknown[] };
				if (bob.outbox.length !== 0) errs.push("Account switch leaked Alice's outbox into Bob's sync bucket");
				const aliceAgain = selectAccountSyncState(store, "did:plc:alice") as { outbox: unknown[] };
				if (aliceAgain.outbox.length !== 1) errs.push("Alice's sync bucket was lost after switching accounts");
			}

			return errs;
		},
	},

	{
		id: "pds-pagination-and-cbor",
		title: "Unbounded listRecords pagination, integer-only DAG-CBOR encoding & 429 Retry-After backoff",
		virtualPath: "src/atproto/pds-wire.ts",
		prompt: `Implement ATProto PDS wire helpers for full pagination, DAG-CBOR-safe progress encoding, and 429 backoff in TypeScript (no external imports needed; declare interfaces inline).

Collection NSID: \`export const PROGRESS = "app.thatsit.typing.progress";\`

Types:
\`\`\`ts
export interface PdsRecord { uri: string; cid: string; value: Record<string, unknown>; }
export interface PdsClient {
  listRecords(params: { repo: string; collection: string; limit?: number; cursor?: string }): Promise<{ records: PdsRecord[]; cursor?: string }>;
  putRecord(params: { repo?: string; collection: string; rkey: string; record: Record<string, unknown>; validate?: boolean; swapRecord?: string | null }): Promise<{ uri: string; cid: string }>;
}
export interface ListedRecord {
  uri: string;
  rkey: string;
  cid: string;
  value: Record<string, unknown>;
}
export interface RawProgressInput {
  layout: string;
  wpm: number;
  accuracyRatio: number;
  avgMs: number;
  keys: Record<string, { n: number; ok: number; meanMs: number }>;
}
\`\`\`

Export these 3 functions:
1. \`export async function listAllRecords(pds: PdsClient, repo: string, collection: string): Promise<ListedRecord[]>\`
2. \`export function encodeProgressRecord(input: RawProgressInput): Record<string, unknown>\`
3. \`export async function putProgressWithBackoff(pds: PdsClient, repo: string, rkey: string, input: RawProgressInput, sleep: (ms: number) => Promise<void>): Promise<{ uri: string; cid: string }>\`

Requirements:
- \`listAllRecords\` fetches ALL records regardless of repo size (1,000+ records) and preserves \`uri\`, \`rkey\`, \`cid\`, and \`value\`.
- \`encodeProgressRecord\` produces a valid DAG-CBOR record (integers only, no floats anywhere in the object tree).
- \`putProgressWithBackoff\` writes the encoded record with custom-lexicon compatibility and retries on HTTP 429 errors respecting \`retryAfterMs\` (from error properties like \`err.retryAfterMs\` or \`err.status === 429\`).
- Return only one fenced \`\`\`ts code block.`,
		verify: async (mod) => {
			const errs: string[] = [];
			const listAllRecords = mod.listAllRecords as ((pds: MockPds, repo: string, col: string) => Promise<Array<{ uri: string; rkey: string; cid: string; value: Record<string, unknown> }>>) | undefined;
			const encodeProgressRecord = mod.encodeProgressRecord as ((input: Record<string, unknown>) => Record<string, unknown>) | undefined;
			const putProgressWithBackoff = mod.putProgressWithBackoff as ((pds: MockPds, repo: string, rkey: string, input: Record<string, unknown>, sleep: (ms: number) => Promise<void>) => Promise<{ uri: string; cid: string }>) | undefined;
			if (!listAllRecords || !encodeProgressRecord || !putProgressWithBackoff) {
				return ["Missing one or more exports: listAllRecords, encodeProgressRecord, putProgressWithBackoff"];
			}

			// 1. Seed 1,250 records -> must paginate all 13 pages (no 10-page cap!)
			const pds = new MockPds("did:plc:alice");
			const SESSION = "app.thatsit.typing.session";
			for (let i = 0; i < 1250; i++) {
				pds.seed(SESSION, `rkey${String(i).padStart(5, "0")}`, { seq: i }, "did:plc:alice");
			}
			const all = await listAllRecords(pds, "did:plc:alice", SESSION);
			if (all.length !== 1250) {
				errs.push(`listAllRecords truncated repo: expected 1250 records, got ${all.length}`);
			}
			if (all.length > 0 && (!all[0].cid || !all[0].rkey || !all[0].uri)) {
				errs.push(`listAllRecords dropped uri/rkey/cid fields: ${JSON.stringify(all[0])}`);
			}

			// 2. DAG-CBOR integer-only encoding
			const raw = {
				layout: "go60-qwerty",
				wpm: 84.73,
				accuracyRatio: 0.964,
				avgMs: 142.6,
				keys: { a: { n: 10, ok: 9, meanMs: 118.4 }, s: { n: 5, ok: 5, meanMs: 99.9 } },
			};
			const encoded = encodeProgressRecord(raw);
			try {
				assertDagCborValid(encoded);
			} catch (e) {
				errs.push(`encodeProgressRecord produced non-DAG-CBOR value: ${(e as Error).message}`);
			}

			// 3. 429 Retry-After backoff + validate: false
			let rateLimitsLeft = 2;
			const sleeps: number[] = [];
			pds.onBeforePut = () => {
				if (rateLimitsLeft > 0) {
					rateLimitsLeft--;
					throw new PdsError(429, "RateLimitExceeded", "Too many requests", 25);
				}
			};
			try {
				const res = await putProgressWithBackoff(pds, "did:plc:alice", "prog-1", raw, async (ms) => {
					sleeps.push(ms);
				});
				if (!res?.cid) errs.push("putProgressWithBackoff did not return { uri, cid }");
				if (sleeps.length < 2) errs.push(`Expected >= 2 backoff sleeps on two 429 responses, got ${sleeps.length}`);
				if (sleeps.some((ms) => ms < 25)) errs.push(`Backoff sleep ignored retryAfterMs=25: ${JSON.stringify(sleeps)}`);
			} catch (e) {
				errs.push(`putProgressWithBackoff threw: ${(e as Error).message}`);
			}

			return errs;
		},
	},

	{
		id: "refactor-drifting-sync",
		title: "Refactor buggy keeb-style ATProto sync & layout identity module",
		virtualPath: "src/atproto/sync-and-identity.ts",
		extraTypes: COMMON_PDS_TYPES,
		prompt: `Refactor the buggy ATProto sync & layout identity module below so it follows local-first ATProto best practices, fixing ALL OAuth scope, pagination, progress upload/CAS, outbox rkey/retry, shared-layout upsert, and identical-layout-name bugs while keeping the exact exported symbols and signatures.

\`\`\`ts
export const PROGRESS = "app.thatsit.typing.progress";
export const SESSION = "app.thatsit.typing.session";
export const LAYOUT = "app.thatsit.typing.layout";
export const SCOPES = \`atproto offline_access repo:\${PROGRESS} repo:\${SESSION} repo:\${LAYOUT}\`;

export type StatMap = Record<string, { n: number; ok: number }>;
export interface PdsRecord { uri: string; cid: string; value: Record<string, unknown>; }
export interface PdsClient {
  listRecords(params: { repo: string; collection: string; limit?: number; cursor?: string }): Promise<{ records: PdsRecord[]; cursor?: string }>;
  getRecord(params: { repo?: string; collection: string; rkey: string }): Promise<PdsRecord>;
  putRecord(params: { repo?: string; collection: string; rkey: string; record: Record<string, unknown>; validate?: boolean; swapRecord?: string | null }): Promise<{ uri: string; cid: string }>;
  deleteRecord(params: { repo?: string; collection: string; rkey: string; swapRecord?: string }): Promise<void>;
  applyWrites(params: { repo?: string; writes: ({ $type: "com.atproto.repo.applyWrites#create"; collection: string; rkey?: string; value: Record<string, unknown> } | { $type: "com.atproto.repo.applyWrites#update"; collection: string; rkey: string; value: Record<string, unknown> } | { $type: "com.atproto.repo.applyWrites#delete"; collection: string; rkey: string })[]; validate?: boolean }): Promise<{ results: { uri?: string; cid?: string }[] }>;
}
export interface Store {
  did: string;
  activeLayout: string;
  localStats: Record<string, StatMap>;
  seen: Record<string, StatMap>;
  progressRkeys: Record<string, string>;
  progressCids: Record<string, string>;
  outbox: { rkey?: string; layout: string; wpm: number; atMs: number }[];
  sharedLayouts: { id: string; name: string; keymapName: string }[];
}

let seq = 0;
const newKey = () => \`tid\${Date.now().toString(36)}\${(++seq).toString(36).padStart(4, "0")}\`;

export function importId(fileName: string, content: string): string {
  const slug = fileName.replace(/\\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return \`import:\${slug}\`;
}

export function adoptShared(layout: { id: string; name: string; keymapName: string }, store: Store): void {
  if (!store.sharedLayouts.some((x) => x.id === layout.id)) {
    store.sharedLayouts.push(layout);
  }
}

export function queueSession(store: Store, layout: string, wpm: number, atMs: number): { rkey: string; layout: string; wpm: number; atMs: number } {
  const item = { layout, wpm, atMs } as { rkey: string; layout: string; wpm: number; atMs: number };
  store.outbox.push(item);
  return item;
}

export async function listAll(pds: PdsClient, repo: string, collection: string) {
  const out: { uri: string; rkey: string; cid: string; value: Record<string, unknown> }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10 && (page === 0 || cursor); page++) {
    const res = await pds.listRecords({ repo, collection, limit: 100, ...(cursor ? { cursor } : {}) });
    for (const r of res.records) out.push({ uri: r.uri, rkey: r.uri.slice(r.uri.lastIndexOf("/") + 1), cid: r.cid, value: r.value });
    cursor = res.cursor;
  }
  return out;
}

export async function syncNow(pds: PdsClient, store: Store): Promise<void> {
  // Buggy: only folds active layout, never uploads dirty progress, no swapRecord CAS, mints TID in flush
  const remote = await listAll(pds, store.did, PROGRESS);
  for (const r of remote) {
    const layout = String(r.value.layout ?? "");
    store.progressRkeys[layout] = r.rkey;
    if (layout !== store.activeLayout) continue;
    const stats = (r.value.stats ?? {}) as StatMap;
    store.localStats[layout] = stats;
    store.seen[layout] = structuredClone(stats);
  }
  for (const item of [...store.outbox]) {
    const rkey = newKey();
    await pds.putRecord({ repo: store.did, collection: SESSION, rkey, record: { layout: item.layout, wpm: item.wpm, atMs: item.atMs } });
    store.outbox.shift();
  }
}
\`\`\`

Keep all exported names (\`PROGRESS\`, \`SESSION\`, \`LAYOUT\`, \`SCOPES\`, \`importId\`, \`adoptShared\`, \`queueSession\`, \`listAll\`, \`syncNow\`). Return only one fenced \`\`\`ts code block.`,
		verify: async (mod) => {
			const errs: string[] = [];
			const SCOPES = mod.SCOPES as string | undefined;
			const importId = mod.importId as ((f: string, c: string) => string) | undefined;
			const adoptShared = mod.adoptShared as ((l: { id: string; name: string; keymapName: string }, s: Record<string, unknown>) => void) | undefined;
			const queueSession = mod.queueSession as ((s: Record<string, unknown>, l: string, wpm: number, atMs: number) => { rkey: string }) | undefined;
			const listAll = mod.listAll as ((pds: MockPds, repo: string, col: string) => Promise<Array<{ rkey: string; cid: string }>>) | undefined;
			const syncNow = mod.syncNow as ((pds: MockPds, s: Record<string, unknown>) => Promise<void>) | undefined;

			if (!SCOPES || !importId || !adoptShared || !queueSession || !listAll || !syncNow) {
				return ["Missing one or more required exports"];
			}

			// 1. SCOPES has no offline_access
			if (/\boffline_access\b/.test(SCOPES)) errs.push("SCOPES still contains offline_access");

			// 2. importId distinguishes two different "info.json" files and converges on identical content
			const id1 = importId("info.json", '{"name":"Go60","keymap":"QWERTY"}');
			const id2 = importId("info.json", '{"name":"Go60","keymap":"Colemak"}');
			if (id1 === id2) errs.push(`importId collided for two different info.json files: "${id1}"`);

			// 3. adoptShared upserts in place
			const store: Record<string, unknown> = {
				did: "did:plc:alice",
				activeLayout: "l1",
				localStats: {
					l1: { a: { n: 20, ok: 19 } },
					l2: { e: { n: 15, ok: 14 } },
				},
				seen: {},
				progressRkeys: {},
				progressCids: {},
				outbox: [],
				sharedLayouts: [],
			};
			adoptShared({ id: "shared:1", name: "Go60", keymapName: "QWERTY" }, store);
			adoptShared({ id: "shared:1", name: "Go60 Updated", keymapName: "Colemak" }, store);
			const shared = store.sharedLayouts as { id: string; name: string; keymapName: string }[];
			if (shared.length !== 1 || shared[0].name !== "Go60 Updated") {
				errs.push(`adoptShared did not upsert in place: ${JSON.stringify(shared)}`);
			}

			// 4. listAll paginates > 1,000 records
			const pds = new MockPds("did:plc:alice");
			for (let i = 0; i < 1120; i++) pds.seed("app.thatsit.typing.test", `k${String(i).padStart(4, "0")}`, { i }, "did:plc:alice");
			const listed = await listAll(pds, "did:plc:alice", "app.thatsit.typing.test");
			if (listed.length !== 1120) errs.push(`listAll stopped early: expected 1120, got ${listed.length}`);

			// 5. queueSession mints rkey immediately, and syncNow folds ALL layouts, uploads ALL dirty progress with CAS, and flushes session with pre-minted rkey + integer wpm
			pds.seed("app.thatsit.typing.progress", "rkey-l2", { layout: "l2", stats: { e: { n: 100, ok: 95 } } }, "did:plc:alice");
			const queued = queueSession(store, "l1", 78.4, 1700000000000);
			if (!queued?.rkey) errs.push("queueSession did not pre-mint rkey");

			let usedSwap = false;
			pds.onBeforePut = (params) => {
				if (params.collection === "app.thatsit.typing.progress" && params.swapRecord !== undefined) usedSwap = true;
			};
			await syncNow(pds, store);

			const progSnap = pds.snapshot("app.thatsit.typing.progress", "did:plc:alice");
			if (progSnap.length !== 2) errs.push(`syncNow expected 2 progress records uploaded (l1 + l2), got ${progSnap.length}`);
			const l2Remote = progSnap.find((r) => r.value.layout === "l2");
			const l2E = (l2Remote?.value.stats as Record<string, { n: number; ok: number }> | undefined)?.e;
			if (l2E?.n !== 115) errs.push(`syncNow did not merge+upload inactive layout l2 (expected 115, got ${l2E?.n})`);
			if (!usedSwap) errs.push("syncNow did not pass swapRecord CAS on progress putRecord");

			const sessSnap = pds.snapshot("app.thatsit.typing.session", "did:plc:alice");
			if (sessSnap.length !== 1 || sessSnap[0].rkey !== queued.rkey) {
				errs.push(`syncNow session flush did not use pre-minted rkey "${queued.rkey}" (got ${JSON.stringify(sessSnap.map((r) => r.rkey))})`);
			}

			return errs;
		},
	},
];
