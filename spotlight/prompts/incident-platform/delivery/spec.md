## Spec

Take the request as triage decided it and turn it into a plan someone can
implement without going back to the requester. What the request wants is decided;
do not reopen it — your job is the how, not the what.

Say in your note: the approach and why it beats the obvious alternative, the
files and functions to change, how it should be tested, and what is explicitly
out of scope. Read enough of the codebase to be concrete — name real things,
not placeholders.

Do not write the implementation. If the plan needs a decision that is not
yours to make — a product call, a schema change, anything hard to undo — put
that to a person instead of choosing.

If the task comes back from Implementation or Code Review, the note it returns
with says what the plan got wrong or missed: revise the plan against that note
rather than starting over.