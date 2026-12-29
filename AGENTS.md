# Agent Instructions for Tidepool

This document guides agents working on tasks in this repository on how to use tools correctly.

## Working with Files

### Read: Always specify a file, never a directory

The `Read` tool only works with **specific file paths**, not directories. If you need to look at code:

❌ **Wrong:**
```
Read /workspace/qa-tidepool/api/test
```
This will fail with `EISDIR: illegal operation on a directory`.

✅ **Correct:**
```
Read /workspace/qa-tidepool/api/test/action-items-log-count.test.ts
```

### Exploring directories

If you need to find files or understand a directory structure:

1. **To list files in a directory**, use Bash:
   ```bash
   ls -la /workspace/qa-tidepool/api/test
   ```

2. **To search for files by pattern**, use Bash with find:
   ```bash
   find /workspace/qa-tidepool/api/test -name "*log-count*"
   ```

3. **To search for content in files**, use Bash with grep:
   ```bash
   grep -r "logger.*count" /workspace/qa-tidepool/api --include="*.ts"
   ```

4. **For large-scale code exploration**, use the Explore agent:
   - Ask it to find files by pattern or search for symbols
   - It's optimized for searching across the codebase

### Common patterns for reading related files

When working on a feature or fix:

1. **Find the test file first** (if you need to look at tests):
   ```bash
   find /workspace/qa-tidepool/api/test -name "*feature-name*"
   ```
   Then Read the specific test file.

2. **Find the implementation file**:
   ```bash
   find /workspace/qa-tidepool/api/src -name "*.ts" | xargs grep -l "functionName"
   ```
   Then Read the specific implementation file.

3. **Look at multiple related files**:
   - Use find or grep first to identify specific files
   - Read each file individually by its full path
   - Don't try to read a directory to look at "all files"

## Tasks with multiple files

When a task requires changes across several files:

1. First, identify the specific files that need to change
2. Read each file completely to understand current state
3. Make your changes
4. Run tests with Bash to verify

Example: "Add logging to endpoints that return item counts"
- Use grep to find endpoint definitions
- Use find to locate relevant test files
- Read specific files by path
- Don't try to read the entire api/src or api/test directory

## Common mistakes and how to avoid them

| Mistake | Problem | Solution |
|---------|---------|----------|
| Reading `/workspace/qa-tidepool/api` | EISDIR error - can't read a directory | Use `ls` or `find` to explore, then `Read` a specific file |
| Reading `/workspace/qa-tidepool/api/test` | EISDIR error - can't read a directory | First run `ls` or `find` to locate the test file you need |
| Not knowing which file to read | Waste time guessing | Use `find` or `grep` to search the codebase first |
| Reading partial files | May miss important context | Always read the entire file (Read will show line counts) |

## Monitor: always pass `description` and `timeout_ms`

`Monitor` is a deferred tool: load its schema with ToolSearch (`select:Monitor`) before the first call. Both `description` and `timeout_ms` are **required**, and exactly one of `command` or `ws` must be given. Leaving out `timeout_ms` fails with `InputValidationError`, even though the docs mention a default.

❌ **Wrong:**
```
Monitor({command: "tail -f dev.log | grep --line-buffered ERROR"})
```

✅ **Correct:**
```
Monitor({
  command: "tail -f dev.log | grep --line-buffered -E 'ERROR|FAILED'",
  description: "errors in dev.log",
  timeout_ms: 300000
})
```

For a single "tell me when X is done" wait, use `Bash` with `run_in_background` and an `until` loop instead. `sleep` in the foreground is blocked.

## Running tests and builds

For any validation or debugging:

```bash
# Run tests in the api directory
npm test -- api/test/feature-name.test.ts

# Check TypeScript
npm run typecheck

# View implementation while working
grep -n "logCount" api/src/routes/action-items.ts
```

---

**TL;DR:** The Read tool works on files, not directories. Use Bash commands (ls, find, grep) or the Explore agent to find the right files, then Read them by their full path.
