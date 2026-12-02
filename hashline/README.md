# @pi-web/hashline

pi extension that overrides the built-in `read` and `edit` tools with hash-anchored line identifiers (`LINE#HASH|content`) for small local models, while preserving exact-match `{ oldText, newText }` edits as a fallback.

- **`read`**: prefixes every text line with `<line>#<2-char-hash>|` (e.g. `42#k9|  const x = 1;`). Default cap is 400 lines / 20 KB when `limit` is omitted (explicit `limit` up to 2,000 lines / 50 KB) to prevent 50 KB dumps into tight local-model contexts. Images pass through unchanged.
- **`edit`**: accepts an atomic `edits[]` list where each edit is either:
  - Hash-anchored: `{ start: "42#k9", end?: "45#m2", newText: "...", after?: boolean }` (replaces `start` or `start..end` inclusive; `newText: ""` deletes; `after: true` inserts after `start`).
  - Legacy exact-match: `{ oldText: "...", newText: "..." }`.
- Every anchor is validated before any write. A hash mismatch aborts with zero writes and returns the current lines with fresh `LINE#HASH|` anchors around the mismatch so the model can recover on the next turn without a separate `read`.
- Accidental `LINE#HASH|` prefixes copied into `newText` are stripped automatically.
- Preserves the exact built-in `"read"` and `"edit"` tool names and `path` parameter so `pi-permission-system`, `pi-subagents` tool allowlists, and `@pi-web/guard` continue working seamlessly.
