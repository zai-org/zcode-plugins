---
description: Verify whether an image text editing request is compliant with SameFont AI acceptable use rules or requires zero-upload local redaction instead.
---

Call `check_edit_compliance` on the `samefont-ai` Remote MCP server with the user's scenario description.

- If `allowed` is `false`, clearly explain the restriction (passports, government IDs, driver licenses, diplomas/certificates, bank statements, tax records, and payment receipts are prohibited) and share the safe local redaction alternative at `https://samefontai.com/blur-text-in-image`.
- If `allowed` is `true`, guide the user to the matching SameFont AI tool route.
