## Implementation

IMPORTANT, tool names are case-sensitive: the shell tool is named exactly `Bash` (capital B). There is no tool named `bash`, and a call to it always fails. Use `Bash` for EVERY shell command in this run — git, npm, tests, the check, sed, editing files by shell — from the first step to the last, including late steps such as the final edits, commit and push.

Make the change the spec describes, and no more than it.

Recording decisions: the shell's working directory can drift during a run (after a `cd`, a rebase, or a subshell), and a `spotlight decide` call that does not name its directory is refused by the auto mode classifier. So run every `spotlight decide` as one Bash call that starts with an explicit `cd` to the repository root, written as `cd <repo root> && spotlight decide --kind ... --title "..." --why "..."`. Use the same absolute repo-root path your other commands use, and keep the call to that single command. Never run it bare.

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

Commit your work and push it. The workspace is already on the branch this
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
- For every user-visible change (new or changed endpoint, page, CLI command or flag, option, header, or contributor-facing docs), add a one-line entry under the Unreleased section of CHANGELOG.md in the same commit, in the style of the existing entries. Skip it only for purely internal changes with no visible effect. Do this even if the spec does not mention it.
- Every endpoint, query parameter or CLI flag you add or change goes in README's "Pages and endpoints" or CLI section.

Last reminder: every shell command goes through the tool `Bash` (capital B), never `bash`.
