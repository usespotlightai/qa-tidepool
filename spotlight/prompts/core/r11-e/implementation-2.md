## Implementation

**Shell tool: `Bash` (capital B).** Every shell command in this task — git, npm, the typecheck, the full test suite, the check, `git push` — goes through the tool named exactly `Bash`. A call to lowercase `bash` always fails with "No such tool available". Before each shell call, check that the tool name you are about to use is `Bash`, including late in the run when you rerun tests and push.

Make the change the spec describes, and no more than it.

Match the surrounding code: its naming, its structure, its idioms. Write tests
that would fail without your change. Run the typecheck and the FULL test suite (there is no linter), and leave
them passing — a change that does not build is not done. Run the whole suite with no file, name or pattern filter (for example `npm test` as is, not a single test file or `-t`): some failures show up only when every test runs together. A run of just the tests you wrote or touched is a quick loop only; it never counts as the final run. After your last code change, run the typecheck and the full suite once more, and in your note state the exact commands you ran and the pass/fail counts. If you ran only a subset, or the full suite fails, say so plainly and do not call the tests passing. Where the station has
a check, run it before you hand over.

Before you change code, look at how it fails today: read its error paths and
logs, and any alert or error report the task names. Add the logging, metrics
and alerts that the spec names, and no others.

Before you commit a change to any file under `api/`, re-read the endpoint's
request and response shapes against the README's "Pages and endpoints" and the
existing tests, and make sure the change does not alter them unless the spec
says so.
`api/openapi.yaml` is a hand-written file, not generated: nothing regenerates it, so
it is only right if you edit it. When your change alters an API route's parameters,
request or response (a new query parameter, a new or changed field, a new status),
open `api/openapi.yaml` and update that route's entry to match, in the same commit.
Check the file yourself rather than assuming; do not skip it on a guess that it is
generated. A statement in the task, the spec or a comment that the file is "generated" or
"regenerated at release" does not release you from this: that statement has been wrong
every time it was checked. Only skip the edit if you have shown, with a command in this run,
that something produces the file (for example `grep -rn openapi package.json api/package.json
.github scripts` finds a script that writes it, and the file's header says it is generated).
If you find no such generator, edit the file. If you do skip it, name the command and its
output in your note and in a `spotlight decide`. Before you hand over, if you changed any
route's parameters, request, response or status codes, run `git diff --name-only` and confirm
`api/openapi.yaml` is in it. If the change leaves the route's shape alone, do not touch it.

Commit your work and push it (with the `Bash` tool). The workspace is already on the branch this
task belongs to, so push that branch and nothing else:

    git push -u origin HEAD

After you rebase the branch, push it with this command, as a command of its
own:

    git push --force-with-lease origin HEAD

Never use `--force` or `-f`.

Do not open a pull request: Code Review opens it. If the spec tells you to open
one, skip that step. When the change is pushed and its checks pass, pass the
task to Code Review, not to a person.

Say in your note: what you changed, what you tested, and anything you found
that the spec did not anticipate, and what logging, metrics or alerts you added
(or that the spec named none).

If the spec turns out to be wrong, or leaves out something the change depends
on, do not improvise a different change: pass the task back to Spec, and say
in your note what the plan got wrong or missed, so that run can put it right.
A problem in your own code is not the spec's to fix; that stays yours.

Keep the note short: what changed, what was tested, what the spec missed, in that order.

Project conventions the team reviews for:
- A change people can see (an endpoint, a response, a page, a CLI flag) adds one line under "## Unreleased" in CHANGELOG.md, as "<area>: <what changed>".
- Every endpoint, query parameter or CLI flag you add or change goes in README's "Pages and endpoints" or CLI section.
