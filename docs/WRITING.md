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

## Starting a new entry
- A new term has no file yet, so do not `ls` or `cat` its path to check. List `docs/glossary/` to see the existing entries, then create the file.
- There are no subfolders: acronyms are entries too, named after the acronym (`docs/glossary/sms.md`, title `# SMS`) and listed in the README like any other term.
