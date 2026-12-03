# MedLedger Pro

A mobile-first, browser-only medical shop due manager. The site is static and can be hosted on GitHub Pages. Customer records are cached in the browser and can automatically sync to your private `balance-sheet-data` GitHub repository.

## Run locally or publish

Open `index.html` in a modern browser, or publish this folder with GitHub Pages. Tailwind, Lucide, Chart.js, and Google Identity Services are loaded from their CDNs, so those optional UI/backup features need an internet connection.

After a GitHub Pages deployment finishes, MedLedger checks the published page, CSS, and JavaScript from the site whenever it loads, while keeping the last working version available offline. This update check uses a service worker on HTTPS sites; opening `index.html` directly as a local file does not support it. If an update is found while the app is already open, use the **Refresh now** notice to load it. The first deployment of the service worker may need one extra reload.

## Private GitHub storage across devices

1. In GitHub, create a **private** repository named `balance-sheet-data`.
2. Create a fine-grained personal access token limited to that repository, with **Contents: read and write** permission.
3. In MedLedger Pro, open **Settings** and connect using `your-github-username/balance-sheet-data` and the token. The app verifies that the repository is private.
4. The data file is `data.json`. New customers, edits, payments, due entries, and deletions automatically sync shortly after saving. Use **Sync now** once to upload existing on-device records to an empty repository.
5. On each phone or computer, open the deployed app and connect to the **same private repository** using a token with access to it. The app loads the shared records on startup. If encryption is enabled, use the same passphrase on each device.

The token and encryption passphrase are stored in each browser's local storage. This is a static client-side app, not a secret-management service: use a dedicated, least-privilege token, do not use a shared/public device, and revoke the token if a device is lost or access should end. Never put the token in source code or share it in chat. The customer-data repository must remain private. Until a device is connected, its changes remain only on that device.

## Backups

Use **Settings → Backup** to download JSON or CSV, restore a JSON backup, or upload a backup to Google Drive. JSON and Drive backups include customer transaction history. Google Drive backup is optional and requires a Google OAuth client ID configured for the site origin. CSV is a convenient customer-list export and does not include transaction details.

## Data compatibility

Existing MedLedger/Balance Sheet JSON arrays remain readable. Older records are normalized with empty village, mobile, transaction, medical-note, and medical-visit fields. Quick-select health concerns on a customer profile are stored in `medicalNotes` and appear in profile medical analytics, but do not count as visits. Structured visit records are stored in each customer's `medicalVisits` array, with one or more concerns per visit; due and payment activity remains in `transactions`. Recording a visit as paid adds both a due and a matching payment entry, while history-only visits do not change the account balance. Visit concerns and medicine names are not inferred from older general notes. Medical notes and visit details are customer data and follow the same local storage, sync, backup, and optional encryption behavior as the rest of the record.
