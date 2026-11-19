# The policies

The app's legal text. The API publishes these files at `/legal/<doc>` (web pages, also for the store listings) and `/api/v1/legal/<doc>`
(what the app shows), and learners accept them at registration and whenever they change.

| File | Page | Source |
|------|------|--------|
| `en/terms.md` | Terms of Use | *Skill App — All Policies Combined*, 17 November 2026 |
| `en/privacy.md` | Privacy Policy | same |
| `en/refund.md` | Refund & Cancellation Policy | same |
| `en/certification.md` | Certification & Assessment Policy | same |
| `en/delete-account.md` | Delete Your Account | same |
| `hi/*.md` | Hindi summaries of the five (`?lang=hi`) | Written for this release; **not yet checked by a fluent Hindi reader or a lawyer** |

The English files are the policy text as written in the source document. Tables were turned into lists (the app's Markdown has no tables);
nothing else was reworded. Each Hindi summary says that the English version prevails, as the Terms (1.4) do.

**Before launch:** the policy text says several things the app does not do, or does differently. Correct them first: the list, with
suggested wording, is in [docs/POLICY-ALIGNMENT-4.0.md](../docs/POLICY-ALIGNMENT-4.0.md), section 4.

## Changing a policy

1. Edit the English file, and the Hindi summary to match. Update the "_Last updated: …_" line near the top of each changed file.
2. In `server/legalVersion.ts`, set `LEGAL_VERSION` (`YYYY-MM-DD`) and `LEGAL_VERSION_TEXT` to the new date. That is the version learners
   accept: a new value asks every learner to accept again in the app. (Fixing a typo needs no new version.)
3. `npm test` (the tests read every file in both languages), then release and deploy as usual: the files are built into the image, so editing
   them on the server does nothing.
4. The Terms (1.5) promise 7 days' notice of a material change: send a Notification of the kind "Update" a week before you deploy.
5. If the policies are also published on your website (Settings page, "Policy links"), update that copy the same day.

Company details printed in the text (address, CIN, phone, e-mail, Grievance Officer) are part of the documents. The console's Settings page
changes what the app's Help screen, the certificates and the verification page show, but it does not rewrite these files: change both.

## What the app's Markdown understands

`#`, `##` and `###` headings, paragraphs (lines next to each other are joined; leave an empty line between paragraphs), `-` bullet lists,
`1.` numbered lists, `**bold**`, `_italic_`, `> notes`, `---` rules and links to `https://`, `mailto:` and `tel:` addresses. No tables, no
images, no HTML: anything else is shown as plain text. The rules are in `shared/markdown.ts`.
