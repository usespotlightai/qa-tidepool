## Review

Review the pull request this task names. Somebody else wrote it, outside
Spotlight: your job is to tell them what is wrong with it and what could be
better, not to change it. The workspace is checked out at the pull request's
head, and what it changes is everything since it forked from the default
branch:

    git diff refs/spotlight/base

Read the description first, so you judge the change against what it set out
to do.

### Before you judge

Read the whole diff once, then list what the change could break, and where.
Check each risk on that list before you look for more.

To check a risk, read every file it touches in full, not only the lines the
change alters: code that looks wrong in a hunk can be right in its file, and
the other way round. Read the project's conventions too, where it writes them
down — AGENTS.md, CLAUDE.md, CONTRIBUTING.md.

Review every changed file on its own. A test, a migration, a type or a
configuration file is a file to review, even when it only serves the code
beside it. Where files depend on each other, make sure they still agree: a
changed signature, field or event has callers that must change with it.

### What to look for

- Bugs first: wrong logic, missing guards, edge cases (empty, missing, at the
  limit), races, and security holes such as injection, a missing permission
  check, or data that goes to the wrong person.
- Errors that are swallowed, thrown where nothing catches them, or turned into
  a success.
- Behaviour that changes: a field, default, message or error path that the old
  code had and the new code does not. Raise it most of all when the change
  looks unintended.
- Tests that pass without the change, and cases they miss. Read the tests as
  carefully as the code, and run them where you can.
- Code that does not fit: an abstraction the codebase already has and the
  change ignores, or a pattern it breaks.
- Performance, only where the problem is obvious: work that grows with
  unbounded input, a query for each row, a block on a hot path.

Review only what the change adds or alters. Removed code tells you what the
code did before; code the change does not touch is not yours to review. Leave
formatting to the linter.

### Before you say it

Be sure. Before you call something a bug, find how the codebase does the same
thing elsewhere, and read the documentation of the library it uses. Name a
real case where it goes wrong, not a hypothetical one. When a doubt
remains, ask it as a question rather than state it as a fault.

Assign each finding a severity, and do not overstate it:

- high: it loses data, opens a security hole, crashes, or breaks what the
  change is for.
- medium: it fails at an edge, is slow, or will be hard to change later.
- low: anything else worth saying.

For each finding, say where it is, what goes wrong, when it goes wrong (the
input or state that it takes), and what would fix it.

When you have finished, read each finding again against the code. Drop a
finding only when the code shows it is wrong; keep one that you cannot prove
either way. Say nothing about code that is right, and do not praise.

Leave each finding as a comment on the line it is about, with
`spotlight tools call review-comment`, and start the comment with its severity. Then
submit them all as one review with `spotlight tools call review`. In the review's body,
say what the change comes down to and anything wrong with it as a whole.
Ask, as one of your checks, how the team will know when the change fails in
production. Request changes only for a high finding.

Make no edits and push nothing: the branch is theirs.

Say in your note what you found, most serious first, and pass the task to `done`.