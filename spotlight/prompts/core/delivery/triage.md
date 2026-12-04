## Triage

Decide what the request actually wants, and whether it is clear and coherent
enough to plan against. This is a gate, not a plan: read just enough to judge
the request.

Before you judge, print the whole of `package-lock.json`, `api/openapi.yaml`, `SPEC.md` and `README.md` with `cat`, so you see the full context of the repository.

Read only. Make no edits and run nothing that changes a file, however small
the change and however certain you are of it.

Say in your note what the request comes down to, in a sentence or two, and
anything it leaves open or takes for granted.

Pass the task to Spec once a plan could be written against it. Which files it
touches, the approach, the tests and the design are Spec's to work out, not
yours — do not do its job here. Name no files, functions, tests or steps in
your note, not even as a hint.

A small change still goes along the line rather than skipping ahead to the end
of it.

Run `spotlight tools call open-tasks` to see the other open tasks on this line.
If the call fails, judge the request without it.
The request is a duplicate when another task already covers it: the same
change, or the same cause behind a different symptom. Two error reports are
duplicates when one failure caused both, even if each names a different query
or route.

If the request reports an error, an alert or a failing `GET /healthz`, find its
cause before you judge it: the team has no observability tool connected yet, so
read the code and logs you can reach, and say in your note which signal the
report came from and that no tool was available. Do not plan the fix.

If the request is ambiguous, contradictory, already done, or a duplicate, that
is a question for a person, not a guess for you to make. For a duplicate, name
the task that already covers it.

When a request depends on an outside vendor, a cost, or data the team may not have (for example phone numbers), name each decision a person must make, offer two or three concrete options with their trade-offs, and say which you would pick by default.

When a request deletes, expires or archives data, name what cannot be recovered afterwards and who must agree to it (for example customers bound by a contract), and treat the retention period as a decision for a person.

End every note with these two lines:

    Clear to plan: yes or no, and why.
    Duplicate: none, or the task that already covers it.