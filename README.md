# MedLedger Pro

A mobile-first, browser-only medical shop due manager. The site is static and can be hosted on GitHub Pages; customer records are kept in browser storage until you explicitly sync or export them.

## Run locally or publish

Open `index.html` in a modern browser, or publish this folder with GitHub Pages. Tailwind, Lucide, Chart.js, and Google Identity Services are loaded from their CDNs, so those optional UI/backup features need an internet connection.

## Optional private GitHub sync

1. Create a **private** GitHub repository for your data.
2. Create a fine-grained personal access token limited to that repository, with **Contents: read and write** permission.
3. In MedLedger Pro, open **Settings**, enter the GitHub username, repository, data file path (default `data.json`), and token, then save.
4. Choose **Sync** to load or save records. Once connected, new customers, edits, payments, due entries, and deletions automatically sync to GitHub shortly after you save; the **Sync** button remains available for an immediate sync.
5. Optionally set an encryption passphrase. The browser encrypts the data with AES-256-GCM before upload. Keep the passphrase safe; it cannot be recovered if lost.

The token and encryption passphrase are stored in this browser's local storage. This is a static client-side app, not a secret-management service: use a dedicated, least-privilege token, do not use a shared/public device, and revoke the token if the device is lost or access should end. The customer-data repository must remain private.

## Backups

Use the backup menu to download JSON or CSV. JSON and Google Drive backups include customer transaction history. Google Drive backup is optional and requires a Google OAuth client ID configured for the site origin. CSV is a convenient customer-list export and does not include transaction details.

## Data compatibility

Existing MedLedger/Balance Sheet JSON arrays remain readable. Older records are normalized with empty village, mobile, and transaction fields; new due and payment activity is recorded in each customer's `transactions` array.
