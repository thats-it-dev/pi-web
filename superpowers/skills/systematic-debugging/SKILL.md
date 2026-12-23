---
name: systematic-debugging
description: Use when encountering any bug, test failure, or unexpected behavior, before proposing fixes
---

# Systematic Debugging

**Core principle:** Find the root cause before attempting any fix. Symptom fixes create rework.

```
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST
```

Use for any bug, test failure, build error, performance problem, or integration issue — especially when a "quick fix" seems obvious or a previous fix failed.

## Phase 1: Root Cause Investigation

Complete Phase 1 before proposing any fix:

1. **Inspect Real State & Error Messages First**
   - When data, progress, settings, or synced records are missing/wrong, inspect the actual state before reading code (screenshot, diagnostics export, or read the ATProto record directly). Never claim data is safe or recoverable from code alone.
   - Read error messages and stack traces completely (line numbers, file paths, error codes).
2. **Reproduce Consistently**
   - Confirm exact steps and whether it reproduces every time. If not reproducible, gather more data instead of guessing.
3. **Check Recent Changes**
   - Inspect `git diff`, recent commits, dependency/config changes, and environment differences.
4. **Instrument Multi-Component Boundaries**
   - When a bug crosses layers (UI → hub → extension, CI → build → deploy, API → DB), log inputs, outputs, and config at each boundary in one run to pinpoint *where* it breaks before investigating that layer.
5. **Trace Data Flow Backward**
   - Start at the bad value and trace upward to where it originated; fix at the source, not the symptom. See `root-cause-tracing.md` in this directory.

## Phase 2: Pattern Analysis

1. Find working examples of similar behavior in the same codebase.
2. Read the reference implementation completely (don't skim).
3. List every difference between working and broken — don't dismiss small differences.
4. Verify dependencies, config, and assumptions.

## Phase 3: Single Hypothesis & Minimal Test

1. State one specific hypothesis: *"I think X is the root cause because Y."*
2. Test it with the smallest possible single-variable change. Never stack multiple speculative fixes at once.
3. If it fails, revert and form a new hypothesis. If you don't understand something, say so and gather more evidence.

## Phase 4: Fix & Verify

1. **Reproduce with a failing test first** (see `test-driven-development`).
2. **Apply one minimal fix** targeting the root cause — no bundled refactoring or "while I'm here" edits.
3. **Verify by running the full suite** and reading the output ("should pass" is not evidence).
4. **3-Fix Stop Rule:**
   - If fix #1 or #2 fails → return to Phase 1 with the new evidence.
   - If **3+ fixes fail** (or each fix breaks something elsewhere / reveals shared-state coupling) → **STOP**. This is an architectural problem, not a missed typo. Discuss fundamentals with Michael before attempting Fix #4.

## Red Flags — STOP and Return to Phase 1

- "Quick fix for now, investigate later" / "Just try changing X and see"
- Bundling multiple changes before testing
- Skipping the reproduction test
- Proposing fixes without inspecting real state or tracing data flow
- Attempting Fix #4 after 3 failed fixes

## When Investigation Shows No Code Root Cause

If evidence proves the issue is truly environmental, timing-dependent, or external: document what was checked, add appropriate handling (retry, timeout, clear error), and add diagnostics. (Most "no root cause" cases are incomplete investigation.)

## Supporting Techniques (in this directory)

- `root-cause-tracing.md` — backward call-stack tracing to original trigger
- `defense-in-depth.md` — multi-layer validation after root cause is fixed
- `condition-based-waiting.md` — replace arbitrary sleeps with condition polling
