---
name: thatsit-atproto
description: Use when building, editing, debugging, or reviewing ATProto OAuth, app-password sessions, lexicons, PDS sync, progress upload, offline outbox, or shared-entity/layout identity in any thatsit.app web app, Pebble PKJS companion, or repo touching ATProto.
---

# ATProto Local-First Sync & Identity Rules

Local storage (IndexedDB) is always authoritative while the user interacts; ATProto sync runs around actions, never inside keystrokes.

## 1. OAuth & Multi-Account Safety

- Use `@atproto/oauth-client-browser` via lazy dynamic `import()` (never block offline boot; clear cached promise on rejection).
- Client metadata: `application_type: "web"`, `token_endpoint_auth_method: "none"`, `dpop_bound_access_tokens: true`, `grant_types: ["authorization_code", "refresh_token"]`, `https:`-only `redirect_uris` (web clients reject `http://127.0.0.1`). Hosted `public/.well-known/oauth-client/client-metadata.json` must match code byte-for-byte.
- **Scopes**: `` `atproto ${collections.map((c) => `repo:${c}`).join(" ")}` `` (single leading `atproto` + granular `repo:<nsid>`). **Never** include `offline_access` (non-standard in ATProto OAuth) or blanket `transition:generic`.
- **Offline-safe `restore()`**: **Never** clear `DID_KEY` on a transient network error (`TypeError`, `AbortError`, 5xx). Only clear `DID_KEY` on explicit revocation (`TokenInvalidError` / `TokenRevokedError` / `deleted` event).
- **Callback cleanup**: handle both `?code=&state=` AND `?error=&state=`, and always strip ALL OAuth callback params (`code`, `state`, `iss`, `error`, `error_description`) via `history.replaceState` in `finally`.
- **DID-scoped sync state**: partition `outbox`, `rkeys`, `cids`, and `seen` by `did` (or clear sync metadata on sign-out / account switch). Never let Account A's outbox upload into Account B's PDS.

## 2. Lexicon Discovery, Authoring & Publishing

- **Check existing lexicons first (reuse > ref > invent):**
  - Search **`lexicon.garden`** (firehose-indexed schemas), **`lexicon.community`** (`community.lexicon.*` shared standards), official `app.bsky.*` / `com.atproto.*`, and inspect live repos & record validation on **`pdsls.dev`**.
  - Verify candidates locally with **`goat`** (`goat lex resolve <nsid>` checks DNS `_lexicon.<authority>` → `com.atproto.lexicon.schema`; `goat lex ls <nsid>` lists sibling NSIDs; `goat lex pull <nsid>` fetches JSON; `goat lex validate <at-uri|file.json>` validates real records).
  - **Fit check:** confirm DNS authority resolves, live records exist on `pdsls.dev`, and `key` (`tid` / `literal:self`), bounds, and `required` fields match (including offline writability without faking required fields). Reuse as-is for interoperability; `"type": "ref"` shared sub-types (`<nsid>#<def>`) if only sub-shapes match; create a custom `app.thatsit.<app>.*` NSID when domain semantics or merge rules diverge (never shoehorn unrelated data into another app's NSID).
- **Author custom lexicons (always a subdomain of `thatsit.app`, i.e. `app.thatsit.<subdomain>.<name>`):**
  - Every proposed custom NSID **must** live under a subdomain of `thatsit.app` (`app.thatsit.<subdomain>.<name>` + `app.thatsit.<subdomain>.defs`, e.g. `app.thatsit.typing.settings` → `_lexicon.typing.thatsit.app`) — **never** the apex `app.thatsit.<name>`. Keep one source of truth in `src/atproto/lexicons.ts` (one subdomain authority per app) and export to `lexicons/<reversed-authority>/<name>.json` (`lexicons/typing/thatsit/app/settings.json`), with a unit test asserting byte-equality so published files never drift.
  - Schema rules: `lexicon: 1`, `defs.main` with `type: "record"`, `key: "literal:self"` (singleton) or `"tid"` (collection), `description` on records, **integers only** (`type: "integer"` — no `number`/`float`; DAG-CBOR rejects floats, so scale fixed-point with `Math.round(...)`), explicit `maxLength` on arrays (`maxGraphemes` is ignored on arrays!) and `maxGraphemes`/`maxLength` on strings, avoid reserved field names like `id` (use `keyId`/`itemId` — `goat lex lint` flags `id`), and prefer advisory `knownValues` over closed `enum`.
  - **Additive evolution only once published:** never rename/delete fields, tighten bounds (`maxLength`/`minimum`), or add new fields to `required` (keep additions optional with reader fallbacks).
  - **Validate & publish:** test every encoder via `new Lexicons().add(parseLexiconDoc(doc))` + `lex.validate(rec.$type, rec)` (assert valid records, zero undeclared fields, float rejection, array caps); run `goat lex lint` + `goat lex breaking`; set DNS TXT `_lexicon.<reversed-authority>` (NOT apex — e.g. `_lexicon.typing.thatsit.app` → `"did=did:plc:..."`); verify `goat lex check-dns` and publish with `goat lex publish`.

## 3. Wire, Pagination & Complete Sync Protocol

- **Custom namespaces**: always pass `validate: false` on EVERY `com.atproto.repo.putRecord`, `createRecord`, and `applyWrites` call (Bluesky PDSes reject unknown custom NSIDs without it). Use `rkey: "self"` for singletons (`getRecord`), `TID.nextStr()` for events, full cursor pagination (`limit: 100` until `!cursor`), `applyWrites` for atomic multi-record flushes, and bounded `429 Retry-After` backoff.

Run every sync inside a **single-flight lock** (serialize overlapping `syncNow`, `flush`, `publish`, `visibilitychange`, `online`) in this exact 4-step order:

| Step | Must do | Never |
| --- | --- | --- |
| 1. Pull ALL | Paginate `listRecords` until `!cursor` for EVERY collection, keeping `rkey` + `cid`. | Hard-cap pages (`page < 10`), discard `cid`, or read only the active layout. |
| 2. Reconcile ALL entities | For EVERY layout/entity: if 2+ remote accumulator records exist (first-run race), **sum/merge ALL of them** and delete duplicate `rkey`s; then fold remote delta **additively** (`local += Math.max(0, remote - seen); seen = remote`) — never `Math.max(local, remote)` which drops one device's independent strokes! | Pick "newest wins", use `Math.max(local, remote)`, or fold only the active layout while saving `progressRkeys` for others. |
| 3. Upload ALL dirty progress | For EVERY local entity whose current post-fold stats differ from `seen[k]` (covers **pre-login**, **offline**, **post-merge**, and **post-remap** progress!), push the **current post-fold stats** with `swapRecord: cid` (or `swapRecord: null` on create). On `InvalidSwap`, re-pull → re-fold → retry (up to 3×). | Only upload inside `pushSession()`, push frozen pre-merge outbox stats over a shared accumulator, or overwrite without `swapRecord` CAS. |
| 4. Flush event outbox | Mint each event's TID `rkey` **at event creation time** (offline included), queue `{ rkey, ... }`, and flush via `applyWrites` (`putRecord` with the **same** `rkey` is idempotent on retry!). Trigger flush on sign-in, `online`, `visibilitychange` (`hidden`), and Sync now. | Mint `TID.nextStr()` inside `flush()` (misdates offline sessions & duplicates on retry), skip queuing while signed out, or rely only on `pagehide`. |

## 4. Identity & Identically Named Layouts / Entities

Display names (`"Go60"`, `"Work"`) and filenames (`"info.json"`) are **non-unique labels**, never primary keys:

- **Content-derived identity**: compute a deterministic canonical content fingerprint (e.g. `fingerprint(canonicalPayload)` — sorted keys/fields, 12-char hex SHA-256 or FNV/WebCrypto hash) for every imported/created layout:
  - **Two different files with the same name/filename** (`info.json` #1 vs `info.json` #2, or two `"Go60"` layouts) get **distinct IDs** (`import:<slug>-<hash>` or `<hash>`) — never overwrite each other or inherit each other's stats!
  - **Two devices publishing the exact same layout** compute the **same fingerprint**: check pulled PDS records by fingerprint (or use a deterministic fingerprint-derived `rkey` / lookup table) so both devices **converge on ONE PDS record** instead of creating duplicate `"Go60"` records!
- **Upsert on pull (`adoptShared`)**: when a pulled shared record has an existing local `id`, **update** its stored geometry/keymap/name in place — never skip because `id` already exists! Remove locally adopted shared records that were deleted on the PDS.
- **Disambiguate duplicate names in UI**: include secondary metadata (e.g. `keymapName`, `source`, or short `rkey` suffix) on records and render disambiguated labels whenever 2+ items share a display `name` (e.g. `"Go60 (QWERTY · shared)"` vs `"Go60 (Colemak · 3m2a)"`) — never repeat bare `"Go60"` or show raw TIDs without the name!
- **Safe deletion**: check references against **ALL** known pairings (both local AND PDS-only records from the pull) before deleting a shared `LAYOUT` record, and delete **ALL** `PROGRESS` rkeys for a deleted pairing.

## 5. Canonical Sync & Identity Patterns

```ts
// 1. Full pagination keeping cid + rkey
export async function listAllRecords(pds: PdsClient, repo: string, collection: string) {
	const out: { uri: string; rkey: string; cid: string; value: Record<string, unknown> }[] = [];
	let cursor: string | undefined;
	do {
		const res = await pds.listRecords({ repo, collection, limit: 100, ...(cursor ? { cursor } : {}) });
		for (const r of res.records ?? []) {
			out.push({ uri: r.uri, rkey: r.uri.slice(r.uri.lastIndexOf("/") + 1), cid: r.cid, value: r.value });
		}
		cursor = res.cursor;
	} while (cursor);
	return out;
}

// 2. CAS put with InvalidSwap retry (re-read post-fold stats + cid INSIDE the loop on every attempt!)
async function putProgressWithCas(pds: PdsClient, key: string, mergeRemote: (remote: StatMap, cid: string) => StatMap, getState: () => { rkey: string; cid?: string; stats: StatMap }) {
	for (let attempt = 0; attempt < 3; attempt++) {
		const { rkey, cid, stats } = getState(); // MUST re-read latest post-fold stats + cid each attempt
		try {
			return await pds.putRecord({ collection: PROGRESS, rkey, record: encodeProgress(key, stats), validate: false, swapRecord: cid ?? null });
		} catch (e) {
			if (!/InvalidSwap/i.test(String(e)) || attempt === 2) throw e;
			const latest = await pds.getRecord({ collection: PROGRESS, rkey });
			mergeRemote(decodeProgress(latest.value), latest.cid);
		}
	}
}

// 3. Content-fingerprinted identity + UI disambiguation for identical names (and identical qualifiers)
export function disambiguateLabels<T extends { id: string; name: string; qualifier?: string }>(items: T[]): Map<string, string> {
	const nameCount = new Map<string, number>();
	for (const x of items) nameCount.set(x.name, (nameCount.get(x.name) ?? 0) + 1);
	const prelim = items.map((x) => ({
		x,
		label: (nameCount.get(x.name) ?? 0) > 1 ? `${x.name} (${x.qualifier || x.id.slice(-6)})` : x.name,
	}));
	const labelCount = new Map<string, number>();
	for (const p of prelim) labelCount.set(p.label, (labelCount.get(p.label) ?? 0) + 1);
	return new Map(prelim.map(({ x, label }) => [x.id, (labelCount.get(label) ?? 0) > 1 ? `${label} · ${x.id.slice(-6)}` : label]));
}
```

## 6. Wrong → Right

- **Wrong**: `catch { localStorage.removeItem(DID_KEY); }` in `restore()` → **Right**: only clear on `TokenInvalidError`/`TokenRevokedError`, keep `DID_KEY` when offline.
- **Wrong**: `syncNow()` folds only active layout and only flushes session outbox → **Right**: fold ALL layouts, then upload EVERY layout where `localStats !== seen[layout]`.
- **Wrong**: `for (let page = 0; page < 10; page++)` in `list()` → **Right**: `do { ... } while (cursor)` until exhausted.
- **Wrong**: Mint `TID.nextStr()` inside `flush()` → **Right**: mint `rkey` when the session/event occurs so offline timestamps and retries are exact and idempotent.
- **Wrong**: `id = "import:" + slug(fileName)` and `if (!exists(id)) save(shared)` → **Right**: content-hash ID (`import:<slug>-<hash>`), deduplicate publish by content fingerprint, upsert on pull, disambiguate duplicate names in UI.
- **Wrong**: inventing a custom NSID without checking existing schemas, using apex `app.thatsit.<name>` (no subdomain), `type: "number"`, `maxGraphemes` on arrays, field named `id`, or putting `_lexicon` TXT at the apex domain → **Right**: search `lexicon.garden` / `lexicon.community` / `pdsls.dev` + `goat lex resolve` first; always use a `thatsit.app` subdomain (`app.thatsit.<subdomain>.<name>`), `type: "integer"`, `maxLength` on arrays, `goat lex lint` + `goat lex breaking`, and `_lexicon.<subdomain>.thatsit.app`.
