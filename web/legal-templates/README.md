# Legal page templates — structure only, NOT legal text

These files are **outlines** for the Privacy Policy and the Terms. They contain no approved wording: every
`[[…]]` marks text the owner and a lawyer must write and approve. They live outside `web/legal/` on purpose,
so nothing here is ever published.

To publish an approved text:

1. Copy the template to `web/legal/privacy.md` (or `terms.md`) **in a private working copy**, have the lawyer
   write every `[[…]]` section, and remove all `[[…]]` markers and any "DRAFT" note.
2. Commit only the approved, final file. The build (`scripts/build-vercel.mjs`) then:
   - refuses the file while it still contains `[[…]]`, "DRAFT", "NOT PUBLISHED" or "not reviewed by a lawyer";
   - publishes it at `/privacy` or `/terms` (`scripts/web-legal.mjs`);
   - links it automatically from sign-in, Settings, the paywall, the proof screen notice and the landing footer
     (unless `EXPO_PUBLIC_PRIVACY_URL` / `EXPO_PUBLIC_TERMS_URL` point elsewhere).
3. Once both texts are live, set `REQUIRE_LEGAL=1` for the Vercel Production environment, so a later build
   without them fails instead of silently hiding the links.

The "Technical facts" lists below are taken from the code (for the lawyer's convenience); they are not a
description of legal bases or obligations, and each one must be checked before it is used.
