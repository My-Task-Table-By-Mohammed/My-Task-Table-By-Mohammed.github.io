# Time Management for Mohamed

Static site (GitHub Pages) with data in Firebase Firestore. Any Google account can sign in; each account keeps its own data under `users/<uid>/`. The older shared data is read-only for the two family accounts (see `OLDACC` in index.html and `firestore.rules`).

## Setup notes
- Firestore rules: paste the contents of `firestore.rules` into Firebase Console > Firestore Database > Rules, then Publish.
- Authorized domain: `my-task-table-by-mohammed.github.io` (Authentication > Settings > Authorized domains).
