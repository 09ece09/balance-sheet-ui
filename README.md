# MedLedger Pro

A mobile-first, browser-only medical shop due manager. The site is static and can be hosted on GitHub Pages; customer records are kept in browser storage until you explicitly sync or export them.

## Run locally or publish

Open `index.html` in a modern browser, or publish this folder with GitHub Pages. Tailwind, Lucide, Chart.js, and Google Identity Services are loaded from their CDNs, so those optional UI/backup features need an internet connection.

After a GitHub Pages deployment finishes, MedLedger checks the published page, CSS, and JavaScript from the site whenever it loads, while keeping the last working version available offline. This update check uses a service worker on HTTPS sites; opening `index.html` directly as a local file does not support it. If an update is found while the app is already open, use the **Refresh now** notice to load it. The first deployment of the service worker may need one extra reload.

## Optional private GitHub sync

1. Create a **private** GitHub repository for your data.
2. Create a fine-grained personal access token limited to that repository, with **Contents: read and write** permission.
3. In MedLedger Pro, open **Settings** and connect with `username/repository-name` and your token. The app verifies that the repository is private before saving credentials in this browser.
4. Use **Settings → General** to choose the data file path (default `data.json`). The **Sync** tab shows status and history and lets you sync immediately. New customers, edits, payments, due entries, and deletions automatically sync shortly after you save.
5. Optionally set an encryption passphrase under **Settings → Security**. The browser encrypts the data with AES-256-GCM before upload. Keep the passphrase safe; it cannot be recovered if lost.

The token and encryption passphrase are stored in this browser's local storage. This is a static client-side app, not a secret-management service: use a dedicated, least-privilege token, do not use a shared/public device, and revoke the token if the device is lost or access should end. The customer-data repository must remain private.

## Backups

Use **Settings → Backup** to download JSON or CSV, restore a JSON backup, or upload a backup to Google Drive. JSON and Drive backups include customer transaction history. Google Drive backup is optional and requires a Google OAuth client ID configured for the site origin. CSV is a convenient customer-list export and does not include transaction details.

## Data compatibility

Existing MedLedger/Balance Sheet JSON arrays remain readable. Older records are normalized with empty village, mobile, transaction, and medical-visit fields. Structured visit records are stored in each customer's `medicalVisits` array, with one or more concerns per visit; due and payment activity remains in `transactions`. Recording a visit as paid adds both a due and a matching payment entry, while history-only visits do not change the account balance. Visit concerns and medicine names are not inferred from older general notes. Medical visit details are customer data and follow the same local storage, sync, backup, and optional encryption behavior as the rest of the record.
