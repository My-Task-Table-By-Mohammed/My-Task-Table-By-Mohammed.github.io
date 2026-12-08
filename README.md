# Time Management for Mohamed

Static site (GitHub Pages) with data in Firebase Firestore. Any Google account can sign in; each account keeps its own data under `users/<uid>/`. The older shared data is read-only for the two family accounts (see `OLDACC` in index.html and `firestore.rules`).

## Setup notes
- Firestore rules: paste the contents of `firestore.rules` into Firebase Console > Firestore Database > Rules, then Publish.
- Authorized domain: `my-task-table-by-mohammed.github.io` (Authentication > Settings > Authorized domains).

## Notes: pictures, files and voice recordings
- Firebase Storage is not used, so the project stays on the free plan. A note's attachments are kept in Firestore, under the account's own data:
  - the note document keeps a short list `files` (id, name, type, size, number of parts, and a tiny preview for pictures);
  - the bytes are cut into parts of 720,000 bytes, stored as base64 in `users/<uid>/noteFiles/<fileId>_<part>` (a document holds less than 1 MiB);
  - `users/<uid>/noteTrash/<fileId>` marks a file to erase: one removed from its note (after the time for «تراجع»), or one whose upload was cut short. The site erases these by itself.
- Limits: 10 MB per file, 30 attachments per note. Pictures are re-encoded to JPEG, at most 1800 px on the long side, before upload.
- The existing rule for `users/{uid}/{document=**}` already covers these collections; nothing to change in the console.
- Files opened on a device are also kept in that device's cache (`tm-files`), so they open again at once and offline; signing out clears it.
