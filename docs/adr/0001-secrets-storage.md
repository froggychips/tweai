# ADR 0001: API keys live in local storage; syncing them is opt-in

- Status: accepted
- Date: 2026-12-08

## Context

Until 1.11.0 every setting, including provider API keys and the MCP token, was written to `chrome.storage.sync` unless the user turned sync off for everything (`settingsArea = 'local'`). That means a BYOK secret is uploaded to the user's Google account and copied to every Chrome profile signed in to it, without the user ever choosing that. Sync is the right default for preferences, not for credentials.

Two more problems sit in the same place:

- `chrome.storage.sync` allows 8,192 bytes per item and 102,400 bytes in total. `customPersonas` and `accountPreferences` are single items and a handful of long personas go over 8 KB; the write then failed.
- The options page wrote storage directly with its own copy of the routing logic, so it could not know which keys are secret (`SECRET_PREF_KEYS` lives in `background.js` and grows with every new provider).

## Decision

1. **Secrets are always stored in `chrome.storage.local`.** The secret list is `SECRET_PREF_KEYS` in `background.js`; routing reads that constant, so a key added there by a future provider is covered automatically.
2. **Syncing secrets is an explicit opt-in**, `syncSecrets` (a per-device flag in local, off for new users), shown as *Sync API keys across my Chrome profiles*. When on (and settings are in sync mode), secrets are written to local **and** sync; reads prefer the sync value, so a key changed on another device still propagates. Turning it off deletes the secrets from sync; the local copy stays.
3. **Non-secret settings keep using the selected area** (`settingsArea`: sync by default, local optional).
4. **Migration.** `migrateSecretsStorage` runs once — on `runtime.onInstalled` (any reason) and lazily from the first `getPrefs` while `syncSecrets` is unset. If any secret is found in sync, it is copied to local, `syncSecrets` is set to **true** (today's behaviour is kept) and a one-time notice is shown in Options. Nothing is deleted from sync, so other devices that still run an older version, or rely on sync, keep working. If no secret is in sync (new install), `syncSecrets` is set to false.
5. **Large items overflow to local.** In sync mode, if `customPersonas` or `accountPreferences` serialises to more than `QUOTA_BYTES_PER_ITEM`, it is written to local on this device; reads prefer the local copy. When it fits again, it goes back to sync and the local copy is removed.
6. **One implementation.** The options page reads and writes through the background (`TTA_PREFS_GET`, `TTA_PREFS_SET`, `TTA_STORAGE_STATUS`, `TTA_STORAGE_MODE`, `TTA_STORAGE_NOTICE_SEEN`), accepted only from extension pages. Chrome errors are returned to the page and quota errors are shown as readable, localised text.

## Consequences

- New users' keys never leave the device unless they opt in. Existing users see no behaviour change until they turn the option off.
- A device that never opted in ignores secrets that appear in sync (e.g. written by an older version on another device); the user enters the key or opts in.
- Overflowing personas are not synced; other devices keep the last version that fitted in sync. The total 100 KB sync quota can still be hit by many medium personas — the error is shown and the user can switch settings to local.
- Every options read/write is a message round trip to the service worker; negligible for a settings page.

## Alternatives considered

- **Chunking** large values into `customPersonas__0..N` plus a count key. Keeps personas synced, but writes are no longer atomic (a concurrent sync from another device can mix chunks of two versions), stale chunks must be cleaned up, UTF-8/JSON escaping makes chunk sizing fiddly, and the 100 KB total and write-rate limits still apply. More code and more failure modes than the benefit justifies for a settings page.
- **Moving secrets to local and deleting them from sync on update.** Simplest, but silently wipes keys on the user's other devices — rejected.
- **Encrypting secrets before syncing.** Needs a user passphrase or a key that would itself have to be synced; no real protection against an attacker who already has the Google account.
- **`chrome.storage.session` for secrets.** Lost on every browser restart; unusable for BYOK.
