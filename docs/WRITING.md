# Writing tidepool's glossary

The glossary explains the words tidepool's API, CLI and web app use, one term per file in `docs/glossary/`.

## Rules for an entry
1. The file is named after the term in kebab case: `docs/glossary/escalation-policy.md`.
2. The first line is `# <Term>` in sentence case.
3. The second paragraph is one sentence that starts with the term in bold and says what it is, not what it does: "**Escalation policy** is the ordered list of people…".
4. A `## In the API` section names the endpoint(s) or field(s) that carry it, in code spans, with the HTTP method: `GET /services/:id/escalation-policy`.
5. A `## Related` section lists 1–3 other glossary terms as relative links, in alphabetical order. Link only to files that exist.
6. No entry is longer than 25 lines. No marketing words ("powerful", "seamless", "easily").
7. American English.
8. Add the term to `docs/glossary/README.md`, keeping its list in alphabetical order.

Run `bash scripts/docs-lint.sh` before you hand over; it must pass.

## Running commands

Your shell already starts in the repository root. Run commands from there with repository-relative paths (`ls docs/glossary`, `bash scripts/docs-lint.sh`) and do not prefix them with `cd <dir> &&`. In auto mode a command with a leading `cd` is not reviewed, and the call is refused with "The server-side auto mode classifier gave no verdict". `scripts/docs-lint.sh` changes to the repository root itself, so it works from any directory.
