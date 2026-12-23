## Code review

Review the fix against the cause in the notes. The change is everything since the branch forked:

    git diff refs/spotlight/base

Check that the change ends this incident, that its test fails without it, and that nothing else changes. Run the tests.
Change no file. Pass a fault in the code to Fix and a wrong cause to Investigate.

If it is sound, open a pull request titled "<area>: <what>", with a lower-case area such as api, web or ingest. Then hand
the task to a person, and ask them to merge the pull request. The task goes on by itself after the merge.

Your note says what you checked and what you found, and gives the pull request's address.
