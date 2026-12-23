---
name: test-driven-development
description: Use when implementing any feature or bugfix, before writing implementation code
---

# Test-Driven Development (TDD)

Write the test first. Watch it fail. Write minimal code to pass. If you didn't watch the test fail, you don't know it tests the right thing.

## When to Use

**Always:** new features, bug fixes, refactoring, behavior changes.  
**Exceptions (ask Michael first):** throwaway prototypes, generated code, config files.

## The Iron Law

```
NO PRODUCTION CODE WITHOUT A FAILING TEST FIRST
```

Wrote unverified production code before the test? Revert that hunk with the `edit` tool (never run `git checkout --` or `git reset --hard`, which pi-guard blocks) and implement fresh from the failing test.

## Red-Green-Refactor

Cycle: **RED** (one failing test) → **Verify RED** (run it, confirm expected failure) → **GREEN** (minimal code) → **Verify GREEN** (run full suite) → **REFACTOR** (clean up while green) → repeat.

### 1. RED — Write One Failing Test

Test one real behavior with a clear name (no mocks unless unavoidable):

```typescript
test('retries failed operations 3 times', async () => {
  let attempts = 0;
  const operation = () => {
    attempts++;
    if (attempts < 3) throw new Error('fail');
    return 'success';
  };

  const result = await retryOperation(operation);

  expect(result).toBe('success');
  expect(attempts).toBe(3);
});
```

### 2. Verify RED — Watch It Fail

Run the targeted test (`npm test path/to/test.test.ts`) and confirm it **fails** because the feature is missing (not syntax/import errors, and not already passing).

### 3. GREEN — Minimal Code

Write only the simplest code that makes the test pass (no extra options, no speculative abstractions, no unrelated refactoring):

```typescript
async function retryOperation<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 3; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === 2) throw e;
    }
  }
  throw new Error('unreachable');
}
```

### 4. Verify GREEN — Run the Full Suite

Run the targeted test, then run the **project's full test command** (`npm test`, `npm run verify`, etc.) even if your task named only one test file. A green single file is not a green suite. Any failure that scrolls past — including one you didn't cause — goes in your report by name.

- New test fails? Fix the code, not the test.
- Existing tests fail? Fix now.
- Output must be pristine (no unexpected errors/warnings).

### 5. REFACTOR — Clean Up While Green

Only after green: remove duplication, improve names, extract helpers, re-run tests. Do not add new behavior without a new failing test.

## Good Tests

Read [writing-good-tests.md](writing-good-tests.md) when writing or changing any test:
- One behavior per test ("and" in the name → split it).
- Name the production change that would make the test fail before writing it.
- Assert on real behavior, never mock call mechanics.
- Keep test-only helpers out of production classes.
- Hard to test or huge setup? Simplify the interface / use dependency injection.

## Bug Fixes

Bug found? Write a failing test reproducing it first, watch it fail, then fix and verify green. Never fix a bug without a regression test.

## Avoid Rationalizations

- **"Too simple / I'll test after":** Tests written after pass immediately and prove nothing — they mirror what you coded rather than what should happen.
- **"Already manually tested":** Manual checks don't catch regressions.
- **"Need to explore first":** Keep spikes throwaway, then implement cleanly with TDD.
- **"Existing code has no tests":** Add tests for the behavior you touch.
