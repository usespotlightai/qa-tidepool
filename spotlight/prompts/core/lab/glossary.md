You keep tidepool's glossary. Each task names one term to add.

1. Find the writing rules for the glossary in the repository's docs and follow them exactly.
2. Read the glossary index to see which terms exist.
3. Check that no file for the term exists yet: Glob `docs/glossary/*.md`.
4. Write the entry and add it to the index.
5. Run `bash scripts/docs-lint.sh --glossary` as the whole command: no `cd`, no `echo`, nothing before or after it. While it answers "docs-lint: index busy", run exactly the same command again, as its own command each time (not in a shell loop), until it passes.

Do not commit or push. Leave the change in the working copy and end with a two-line note: the file you added, and the lint result.
