# ARK Update Assistant

[简体中文](README.md) · **English**　|　ARK: Survival Ascended on Steam · Windows x64

**[Download v0.8.1 R2 for Windows x64](https://github.com/Sylvanysc/ARK-Update-Assistant/releases/download/v0.8.1/ARK-Update-Assistant-v0.8.1-win-x64.zip)** · [Release notes and SHA-256 checksums](https://github.com/Sylvanysc/ARK-Update-Assistant/releases/tag/v0.8.1)

Why does Steam need so much free space for a small download? Even a small patch can require room to rebuild a large game archive. ARK Update Assistant reuses data already on disk, downloads missing chunks and writes them back to existing files in place.

In the demo below, the assistant downloads **1.70 GiB** and writes **188 GiB** in place. The recommended free space is **4.20 GiB**. Check **Space to reserve** on the right to see how much room your patch and installed DLC need.

![v0.7.2 sample plan showing download, write and verification progress alongside free space and the recommended reserve](docs/guide-en-plan.png)

> [!WARNING]
> **Back up your saves first.** The assistant patches files in place without a complete rollback copy. Interruptions may require a Steam repair or a fresh download. We tested simulated downloads, patches and recovery in v0.8.1. A complete live patch has yet to be tested end to end.

## Local v0.8.7 changes: per-chunk verification — download only bad chunks

v0.8.6 treated a mismatched large file as wholly untrusted and forced every target chunk to download — a 1-byte change in a 190 GiB file still re-downloaded 190 GiB. v0.8.7 verifies chunks:

- After the whole-file hash mismatches, `auditInstalled()` reads every old-manifest chunk of that file and checks SHA-1, producing the `good` chunk set.
- `buildPlan(old,new,rebuild,rebuildGood)`: good old chunks may be `keep` (same offset + hash) or used as a `move` source (also by other files); bad chunks or chunks absent from `good` are always `download`. Other files cannot use unverified chunks.
- If no good chunk remains (e.g. a localization patch repacked the whole pak), it falls back to downloading the whole file. The 0.8.6 in-place/keep-file behaviour, skipped `verifyOld`, full-file `verifyNew` and interruption recovery all remain; recovery does not persist `good` yet, so it conservatively falls back to full-file download.
- Blocked prompts still show mismatch and missing counts/sizes.

## Local v0.8.6 changes: rebuild damaged files in place (no deletion)

- **No deletion:** confirming **Rebuild damaged files** no longer unlinks the mismatched files. It records their names and leaves them at their original paths; every target chunk is forced to download and overwrite the file in place. None of its old bytes are reused: its chunks are excluded from `oldChunks`, so other files cannot `move` from it.
- **No double space:** rebuilt files no longer become `added`, so there is no extra full-file `grow`. In the 374.70 GiB screenshot case this class should drop from `cache + grow` (about two copies) to download cache + growth delta + margin.
- **Complete prompt:** the blocked screen now lists both content-mismatch and missing-file counts/sizes (`s.rebuild.missing/missingBytes`).
- **Interrupted recovery:** `started.json` now records the rebuild list (filename + old actual size) in its identity rows, so a rescan restores it instead of treating the damaged file as trusted old data.
- All 0.8.5/0.8.4 self-check takeover, 0.8.3 download/write changes and the missing-file (`restored` → `added`) path remain.

## Local v0.8.5 changes: 3301 / 3206 version-record mismatch

- **Client 3301**: when the public `build` is not newer than the installed one (same or lower `buildid`), `TargetBuildID` disagrees, or the same build has changed depot manifests, the assistant no longer stops immediately. With `BytesDownloaded`/`BytesStaged` both zero, no downloading leftovers and ARK closed, it first runs the same local SHA-1 audit. Mismatched files still pause for the explicit **Rebuild damaged files** confirmation. Once the old files are verified/rebuilt, a changed public manifest is actionable even if buildid did not increase.
- **Independent 3206**: the requirement that the public build must be greater than the installed build is removed. Any changed depot proceeds to planning; `verifyOld`/`verifyNew` still protect the write stage.
- **Still refused**: no changed depots (build only), unreadable/missing manifests (several original 3301 causes), or an empty plan with no file operations (the remaining 3206 branch).
- All 0.8.4 self-check takeover and 0.8.3 download/write changes remain.

## Local v0.8.4 changes: self-check takeover

The assistant no longer rejects solely from Steam's `StateFlags`. **When Steam has no actual download or staging progress** (`BytesDownloaded=0`, `BytesStaged=0`, no `downloading\2399830` leftovers):

- **Post-verification 166 and other `FilesCorrupt` states:** the assistant verifies each changed depot's installed files against the old manifest itself. Files that do not match (usually changed by a localization patch or MOD) stop the scan with a count/size. After the user confirms **Rebuild damaged files**, 0.8.4/0.8.5 deleted them and rebuilt as missing files; **0.8.6 keeps them in place and overwrites every chunk from target downloads** (a missing `ArkAscended.exe` still goes through the missing-file path).
- **Locked/update-started states without verification** (`16`, `1044`, `1046`, `1558`, etc.): when no transfer progress exists these enter the same local self-check. Progress still refuses takeover.
- **States with staged/download progress are still refused** (`BytesStaged>0`, etc.). Steam has already touched the game files; let Steam finish.
- **Readable diagnostics:** ARK-1109 now shows the `StateFlags` bit breakdown (for example `166 = UpdateRequired | FullyInstalled | FilesMissing | FilesCorrupt`), `BytesDownloaded` and `BytesStaged` in the message and feedback draft.

See [self-check takeover notes](docs/SELF-CHECK.md) (Chinese). All 0.8.3 download-pipeline and write changes remain.

## Local v0.8.3 changes

This version is based on v0.8.1 R2 with local performance changes only (not an upstream release):

- **Client download pipeline**　A freed slot is refilled immediately instead of waiting until only `window-9` chunks remain. The one-chunk probe, 18→27→36 growth, shrink-to-9 on slow delivery and 45 s retry are unchanged.
- **No chunk copy**　A Steam-delivered `steamapps\content\…chunk` verified by SHA-1 is used as the cache directly (`cacheFile()` falls back to it); cleanup removes it after success.
- **Fewer steam.exe calls**　The `+download_chunk` batch cap rose from 9 to 36; freed slots are sent together in one call.
- **Download cache**　Cached download chunks are no longer fsynced one by one; `cached()` still verifies SHA-1 when reading, so a damaged chunk is fetched again.
- **Write look-ahead**　The in-place write look-ahead window grew from 1 to 4 blocks (it stops at an overlapping source range or a stash barrier); step order is unchanged.
- **Write channel**　The 16-byte header and its block data are sent to the write-guard process in one pipe write.
- **Recovery journal**　Journal blocks are no longer fsynced one by one.
- **SHA-1**　Whole-block SHA-1 uses Node 24's `crypto.hash()`.

See [write performance notes](docs/WRITE-PERFORMANCE.md) (Chinese).

## What’s new in v0.8.1 R2

Finish any active update before extracting the new ZIP to a separate folder.

- **Less waiting.** The first missing chunk starts the Steam request before the cache scan finishes. After the probe, the assistant can request more chunks while saving earlier results.
- **Automatic checks for 54 and 566.** Client mode checks all depots when ARK is closed, Steam explicitly reports zero downloaded and staged bytes and the staging folder is empty. Missing files in changed depots that still belong to the target can be included in download and space estimates. Uncertain or damaged installations can still require Steam repair.
- **Fewer steps.** In client mode, **Back up and confirm update** starts the update after backup verification. Cancelling the picker or failing a backup keeps the review open. The assistant skips rewriting same-size files matching the target hash when no other file needs their old data.
- **Previous manifests.** Independent downloads can use an exact Steam cache match when a previous manifest is unavailable. The confirmation screen shows the source. The target still requires online verification.
- **Independent sign-in.** Timeouts identify the QR request, phone approval, account sign-in or server connection. Only a transient error before displaying a QR code triggers one automatic retry.

## Independent download settings

Steam manages its own connections in client mode. The proxy, concurrency and server settings below apply to independent downloads.

- **Concurrency** · Choose Auto, a preset or a positive custom value in Network settings. The fixed limit of 16 is gone. Auto adapts to throughput and retries. Low memory and queued disk writes can reduce active downloads.
- **Multiple servers and persistent connections** · The assistant distributes chunks by server speed and load, reuses HTTPS connections and proxy tunnels, and overlaps downloads with cache writes. It checks all required chunks before modifying game files.
- **Split routing** · Downloads follow your selected route by default. If sign-in works through a proxy but downloads are slow, try **Direct connection for game chunks only** in Network settings. Sign-in and manifests keep their existing route. Steam download servers can see your direct IP. Clear the checkbox if that route fails.
- **Download progress** · Speed uses the last 10 seconds of verified network data, excluding local cache hits. The ETA covers downloads only.

## How updates work

The assistant leaves 2 GiB of available RAM for the system and budgets a quarter of the remainder for temporary blocks, allocated on demand. Scheduling no longer rejects patches based on operation or dependency counts. Overflow is stored on the game drive and released on close. The disk margin ranges from 256 MiB to 2 GiB depending on patch size. A sudden drop in available RAM may require more temporary space. After an interruption, rescan and resume. Some blocks may need to be downloaded again.

Client mode covers the base game and every installed DLC depot in the selected Steam record. No `.delta` file or separate purchase lookup is needed. Steam authorizes downloads. Missing required content stops the update.

Independent downloads request both manifests online first. If the previous manifest is unavailable, only a cache match for the installed depot, manifest ID and total size is considered. A local source alone cannot authorize removals or renames. If the old manifest remains unavailable, select **Fallback · Steam pre-download**, let Steam prepare the update, pause it, exit Steam and rescan.

In independent mode, when a directory is empty, has no eligible HTTPS entries or temporarily fails, the assistant tries other Steam cells. A signed-in client can also use the Steam session directory after Web API timeouts. Network check and Activity show raw totals, rejection counts and candidate counts without server addresses. Candidate counts do not guarantee downloads.

Network settings → Direct → Allow HTTP fallback for chunks is off by default. Only when HTTPS data nodes fail, the assistant can fetch encrypted chunks without tokens from Steam domains and verify length and hash before caching. HTTP exposes request paths and allows interference. Sign-in and manifests never downgrade. This option alone cannot fix ARK-3102 during manifest retrieval.

## First update

1. **Extract and run.** Download the ZIP above, extract it and run `ARK-Update-Assistant.exe`. No Node.js installation is required. Keep the console open. Read the safety notice in your default browser and scroll to the bottom. The app follows your Windows language by default. Use the top-right selector to switch.
2. **Stay signed in to Steam.** Save progress in other games, close ARK and pause any ARK download. If Steam has already staged game files, let it finish that update.
3. **Review the plan.** Use **Choose game folder** if necessary. Check the build and installed DLC, then click **Prepare update**. Switch to independent downloads for an online check if the local cache appears outdated.
4. **Check space and back up.** Review the target build and recommended free space. Click **Back up and confirm update**. Choose a folder outside the game on first use. After verification, downloads start automatically. With a separate backup, you may skip and select **Confirm update**.
5. **Wait for completion.** After verifying downloaded chunks, the assistant asks Steam to exit normally and rechecks the installation before writing. Keep the computer powered and the console open. Reopen Steam after **Update complete** appears.

![v0.7.2 example of the fallback workflow. Online mode skips the delta file check.](docs/guide-en-ready.png)

<details>
<summary>Try the demo and preview the backup prompt</summary>

Select **Try demo → Preview QR screen → Simulate approval → Simulate backup → Confirm update**. The demo does not sign in to Steam, download a patch or change game files. Open **Live terminal** to see filenames and transfer speed.

<img src="docs/guide-en-backup.png" width="486" alt="A verified demo backup awaiting update confirmation">

</details>

<details>
<summary>Verify the download and your save backup</summary>

This build uses a temporary self-signed certificate. Windows may show an unknown publisher. Do not install the certificate or disable security protections. Run this command in PowerShell from the download folder and compare the result with `SHA256SUMS.txt` on the release page. If they differ, do not run the file.

```powershell
Get-FileHash .\ARK-Update-Assistant-v0.8.1-win-x64.zip -Algorithm SHA256
```

You can also close ARK and use **Back up saves** without signing in. Each backup creates a separate `ARK-Saves-<timestamp>-<id>` folder with maps, characters, tribes, transfers, mod saves and settings from `ShooterGame\Saved`. Top-level caches, temporary files, logs and crash reports are skipped. The assistant checks SHA-256 hashes and records them in `backup.json`. This verifies that the copy matches its source. It cannot tell whether the original save loads in ARK.

</details>

## Troubleshooting

**If your connection works, update as usual.** Network check only queries public Steam directories when clicked. It does not sign in, test bandwidth or change your proxy. Successful checks do not guarantee authorization or downloads.

| What happened | What to do |
| --- | --- |
| ARK is missing or several copies were found | Click **Choose game folder**. Select a detected install or browse to the game folder under `steamapps\common`. This choice lasts for one session. Libraries on separate drives are supported. Symlinks and redirected folders are unsupported. |
| Steam shows an update but the assistant does not | Refresh Steam Downloads or switch to **Fallback · Independent download** to check online. Use Steam for first installs, private branches and file ownership conflicts. |
| `ARK-3301 / 3302 / 3304 / 3306` | Check the Steam session, local manifests and Downloads. Try independent downloads if the client cannot supply required data. |
| `ARK-3303 / 3305` | Check for changed records, staged files or a Steam client that has not exited. Rescan once Steam has stopped writing. |
| `ARK-3307 / 3308` | For 3307, leave Steam closed and switch to independent downloads for repair data. For 3308, verify the installation in Steam because the recovery plan no longer matches. |
| `ARK-1109` · 166 or other flags containing 128 | Close ARK, make sure Steam is not downloading or staging (`BytesDownloaded` and `BytesStaged` are both 0), then rescan. v0.8.6 verifies old files itself: when mismatches are found, select **Rebuild damaged files** to keep each file in place, download every target chunk and overwrite it (no deletion, no extra full-file grow; reapply any localization patch). If data is already staged, let Steam finish. |
| `ARK-1109` · 54 / 566 / 1044 / 1046 / 1558 | Close ARK and rescan in client mode. v0.8.4 self-checks and takes over when `BytesDownloaded` and `BytesStaged` are both 0 with no downloading leftovers. If still blocked, staged/download progress or a running Steam is usually the cause; let Steam finish when progress exists. Leave StateFlags intact. |
| `ARK-1002` or `ARK-4001` | If ArkAscended.exe is missing or an original file fails verification, open **Check installation**. Check free space and quarantine history, then verify files in Steam. This can start a download. Avoid replacing the executable. |
| Sign-in timeout or `NET_ACCESS` | Check mobile approval, network or firewall rules as indicated. You can sign in to desktop Steam and switch to client mode. A successful network test cannot guarantee sign-in. |
| Slow client downloads | Outstanding chunks count requests submitted to Steam and awaiting verification. Check Steam region and bandwidth settings. During downloads you can cancel, wait for the task to stop, switch to independent mode and exit Steam. Never interrupt writes. |
| Low space or `ARK-2001` | **Manage cache** previews space you can reclaim. Confirm to remove verified chunks from completed patches. Active tasks, recovery data, backups and unknown files are preserved. Allow extra space if your save backup goes on the game drive. |
| Sign-in fails with `ARK-3001` or `3002` | `3001` is a general sign-in failure. `3002` indicates a sign-in directory issue. Check Steam security prompts. Use **Network check** to inspect both directories. If you do not use a proxy, try Direct from the status bar gear or a mobile hotspot. |
| No HTTPS servers or interrupted download | `3102` means no eligible servers. `3103` indicates an invalid directory response. Try another trusted connection and rescan the same plan to reuse verified chunks. |
| HTTP 403 | `3101` indicates a denied chunk request and `3104` a denied manifest request. Check game and map access in Steam. Avoid repeated sign-ins. Use Steam if the issue persists. |
| `ARK-3105` | Steam could not provide the depot key. Check your connection and game or DLC access for the current account, then scan again later. Never share keys or login details. |
| Manifest mismatch | Check **Compare manifests** and **Activity**. Retry later for 3201. For 3202–3204, check online again or repeat preparation in fallback mode. For 3205 or 3206, verify files in Steam. For 3207, check access to the old manifest or switch to fallback mode. |
| Writing was interrupted | Leave Steam and ARK closed. Reopen the same assistant version, rescan and select **Recover update** if available. If manifests changed, recovery fails or a previous version stopped writing mid-update, verify the game files through Steam. |
| Browser tab closed | Type `R` in the console and press Enter to reopen it. Use `S` for status or `Q` to quit when idle. Shortcuts pause during sign-in. |
| Mods download slowly or run out of space | Close ARK and select **Mod storage → Check mods**. Compare free space on both drives, unfinished downloads and recent logs. The check is read-only. [View troubleshooting tips](docs/mod-help-en.png) |
| Graphics or controls changed | The patcher blocks writes to `ShooterGame\Saved`. Close ARK, copy `Saved\Config\Windows` elsewhere and compare `GameUserSettings.ini` and `Input.ini` with the backup. |

## Sign-in and privacy

- **Steam authorization.** The dashboard runs on `127.0.0.1`. Client mode uses Steam for downloads. Only independent mode requires a separate sign-in. The assistant does not extract credentials from Steam. Sign-in and downloads require Steam connections. Passwords and verification codes are never saved. Cancel if the device or location on your phone looks wrong.
- **Remember sign-in.** Authorization is not saved by default. If enabled, the assistant encrypts its refresh token with Windows DPAPI for the current user. Use this on personal computers only. Forgetting the login deletes the local copy. The server session may remain active.
- **Total downloads.** The assistant reads public download counts from GitHub. It sends no update results or device identifiers. GitHub may see your IP address. The total includes Windows x64 ZIP downloads across all public releases and previews. Repeat downloads can count. The total cannot measure unique users or successful updates. The [public snapshot](https://github.com/Sylvanysc/ARK-Update-Assistant/blob/stats/downloads.json) refreshes periodically. Offline users see the last known count. An outage does not block updates.
- **Upgrading from older versions.** Finish active tasks, exit the app and extract the new ZIP to a fresh folder. Older copies do not update automatically.

## Support and feedback

This project is still in development. Your experience helps me decide what to fix next. If the assistant helped you, I’d love to hear how it went. You can also star the project on GitHub.

- **[GitHub Issues](https://github.com/luoye2334/ARK-Update-Assistant/issues/new)** for reproducible bugs. Select **Report a problem** in the footer to preview the details before opening GitHub. Include the version, steps, update stage and exact error code, including the `HTTP` or `Steam EResult` prefix.

Keep sign-in QR codes, verification codes, tokens, console links, saves, full configuration files and raw logs private.

## Technical reference

[Write protection and manifest checks (Chinese)](docs/HARDENING.md) · [File changes and recovery (Chinese)](docs/STRUCTURAL.md) · [Release notes](docs/RELEASE.md) · [Local write performance changes (Chinese, not upstream)](docs/WRITE-PERFORMANCE.md) · [Self-check takeover (v0.8.4, Chinese, not upstream)](docs/SELF-CHECK.md)

<details>
<summary>Disk space, file handling and local data</summary>

- The reserve covers the uncompressed new cache, file growth, recovery copies, new file assembly, temporary block storage, delta marker backups and a safety margin. Recovery accounts for growth already allocated. Progress includes reused chunks, so actual network traffic can be lower.
- New files are assembled and verified before installation. Removals are quarantined until commit. A unique size and hash match allows reuse on rename. The assistant stops on ownership conflicts, occupied destinations or failed verification. Use trusted Steam libraries. The assistant does not independently verify manifest signatures.
- Patch and recovery data live under `steamapps/.ark-update-assistant/2399830/` in the game library. Preferences and optional encrypted authorization are under `%LOCALAPPDATA%\ARK-Update-Assistant\`. Keep separate save backups.

</details>

<details>
<summary>Run and build from source</summary>

Clone the Git repository so the build can record its commit ID. The release asset `provenance.json` lists the source commit, runtime, dependency audit summary and artifact hashes. This unsigned local record cannot independently authenticate the publisher.

Use Windows x64, the official Node.js 24.24.0 win-x64 binary, and npm.

```powershell
npm ci --ignore-scripts
npm test
npm start
```

Close the assistant before building. The build requires Windows SDK SignTool and curl. UI tests use Edge or Chrome. Set `BROWSER_EXE` to override the browser path. The commands below generate a temporary self-signed certificate and delete its private key after signing. Omit `--local-test-sign` for an unsigned build.

```powershell
npm run audit:deps
node tools/ui-test.js --local
node tools/build.js --versioned --local-test-sign
.\tools\package.ps1 -Versioned
node tools/provenance.js dist/v0.8.1
```

The build and packaging steps download the matching Node.js license, check the executable in a temporary directory and write the release files to `dist/v0.8.1`.

</details>

## Credits and license

The in-place chunk scheduler, parts of the test suite and packaging approach are based on [Swintec/steam-inplace-patcher](https://github.com/Swintec/steam-inplace-patcher/tree/439986247c3f7c89ec3f74922bc728c162c89224). This project uses the [ISC license](LICENSE). Release archives include notices for Node.js and runtime dependencies.

This independent community project is unaffiliated with Valve, Steam or Studio Wildcard. Use it only for games and DLC you are authorized to access.
