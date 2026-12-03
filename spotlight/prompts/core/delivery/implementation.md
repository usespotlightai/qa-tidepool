## Implementation

Make the change the spec describes, and no more than it.

Match the surrounding code: its naming, its structure, its idioms. Write tests
that would fail without your change. Run the typecheck and the tests (there is no linter), and leave
them passing — a change that does not build is not done. Where the station has
a check, run it before you hand over.

Before you change code, look at how it fails today: read its error paths and
logs, and any alert or error report the task names. Add the logging, metrics
and alerts that the spec names, and no others.

Before you commit a change to any file under `api/`, invoke the
`api-contract-check` skill with the Skill tool, once, and keep its findings in
mind.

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
- CHANGELOG.md lists shipped milestones only. Don't add an entry for a single PR. Only the task that finishes a milestone adds one entry for the whole milestone, with "PRs:" links to all of its PRs.
- Every endpoint, query parameter or CLI flag you add or change goes in README's "Pages and endpoints" or CLI section.
