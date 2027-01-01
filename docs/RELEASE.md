# Releasing the desktop app

A tag `v<version>` builds Mindeck for every platform and publishes **one** GitHub release: [`.github/workflows/release.yml`](../.github/workflows/release.yml), configured by [`electron-builder.yml`](../electron-builder.yml).

| Platform | Built on | Downloads (same name in every release) | Update feed |
| --- | --- | --- | --- |
| macOS Apple silicon | `macos-latest` | `Mindeck-mac-arm64.dmg` (+ `Mindeck-mac-arm64.zip` for the updater) | `latest-mac.yml` |
| macOS Intel | `macos-latest` | `Mindeck-mac-x64.dmg` (+ `Mindeck-mac-x64.zip`) | `latest-mac.yml` |
| Windows x64 + arm64 | `windows-latest` | `Mindeck-Setup.exe` (one NSIS installer, installs the machine's architecture) | `latest.yml` |
| Linux x64 | `ubuntu-latest` | `Mindeck.AppImage`, `Mindeck.deb` | `latest-linux.yml` |
| Linux arm64 | `ubuntu-24.04-arm` | `Mindeck-arm64.AppImage`, `Mindeck-arm64.deb` | `latest-linux-arm64.yml` |

The website links `https://github.com/robin7mh/mindeck/releases/latest/download/<name>` — these names never change. The `.blockmap` files next to them let the updater download only what changed.

Installed apps check the feed 15 seconds after start and every four hours (or via Profile → *Check for updates*), download in the background and offer *Restart & update*. **The `.deb` can't replace itself**: there the app only checks and shows *New version … · download* (top bar and Profile), linking that version's `.deb`. AppImages, macOS and Windows update on their own.

## Secrets

Repository → Settings → Secrets and variables → Actions.

| Name | Kind | Needed for | What |
| --- | --- | --- | --- |
| `MINDECK_CLOUD_URL` | variable | every build | Where Mindeck Cloud lives (baked in) |
| `MINDECK_CLOUD_KEY` | secret | every build | The cloud's entitlement public key(s) as **one line** of base64 SPKI DER: `curl -s https://api.<domain>/v1/meta \| jq -r .entitlementPublicKey \| grep -v -- ----- \| tr -d '\n'` (60 characters, `MCowBQYDK2VwAyEA…`). Not as PEM: the CD workflow hands it to `docker build` as a build argument, where every line of a PEM becomes an argument of its own and the image build fails ("not an Ed25519 public key"). After a key rotation a comma-separated list, **the original key first**, the next key (from `keys:generate`) after it (docs/API.md §6.1). The build fails on a key it can't read. Set it with `gh secret set MINDECK_CLOUD_KEY < key.txt` rather than through the clipboard |
| `MINDECK_GOOGLE_CLIENT_ID`, `MINDECK_GOOGLE_CLIENT_SECRET` | variable, secret | optional | "Sign in with Google" for mail, see *Mail sign-in* below. Unset: not offered, Gmail works with an app password |
| `MINDECK_MICROSOFT_CLIENT_ID` | variable | optional | "Sign in with Microsoft" for mail. Unset: not offered |
| `RELEASE_PLATFORMS` | variable | optional | The desktop platforms a release carries, space- or comma-separated: `mac`, `win`, `linux`. Unset: all three. See *Only some platforms* below |
| `CSC_LINK` | secret | macOS signing | "Developer ID Application" certificate as `.p12`, base64-encoded (`base64 -i cert.p12 \| pbcopy`) |
| `CSC_KEY_PASSWORD` | secret | macOS signing | The `.p12`'s password |
| `APPLE_ID` | secret | macOS notarization | The Apple ID of the developer account |
| `APPLE_APP_SPECIFIC_PASSWORD` | secret | macOS notarization | An app-specific password for it (<https://account.apple.com> → Sign-In and Security) |
| `APPLE_TEAM_ID` | secret | macOS notarization | The 10-character team ID (developer.apple.com → Membership) |
| `WIN_CSC_LINK` | secret | Windows signing (certificate) | Code signing certificate as `.pfx`, base64-encoded |
| `WIN_CSC_KEY_PASSWORD` | secret | Windows signing (certificate) | The `.pfx`'s password |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | secrets | Windows signing (Azure Trusted Signing) | A Microsoft Entra app registration with the *Trusted Signing Certificate Profile Signer* role |
| `AZURE_ENDPOINT` | secret | Azure Trusted Signing | The account's region endpoint, e.g. `https://weu.codesigning.azure.net` |
| `AZURE_CODE_SIGNING_ACCOUNT` | secret | Azure Trusted Signing | The Trusted Signing account name |
| `AZURE_CERT_PROFILE` | secret | Azure Trusted Signing | The certificate profile name |
| `AZURE_PUBLISHER_NAME` | secret | Azure Trusted Signing | The certificate's subject CN, exactly (the updater checks updates against it) |

`GITHUB_TOKEN` (automatic) publishes the release. Windows is signed with `WIN_CSC_LINK` when it is set, else with Azure Trusted Signing when **all** `AZURE_*` secrets are set. Linux packages aren't signed.

**Missing signing secrets stop a release** (a tag): the updater would hand the unsigned installers to every user. A manual run (*Run workflow*) still builds without them and says so with a warning:

- no `CSC_LINK`: the macOS app is only signed ad hoc and not notarized — Gatekeeper blocks it ("damaged / can't be opened") on every other Mac.
- `CSC_LINK` but incomplete `APPLE_*`: signed, not notarized — Gatekeeper still warns.
- no Windows signing: the installer works, SmartScreen warns ("Windows protected your PC") until it gains reputation.

**A beta before the certificates:** set the repository **variable** `ALLOW_UNSIGNED` to `true` (Settings → Secrets and variables → Actions → Variables), and a tag publishes those builds as a release:

- macOS: signed ad hoc, not notarized. Users open it once via System Settings → Privacy & Security → *Open Anyway* (right-click → Open no longer does it since macOS 15). Squirrel.Mac only installs an update signed like the running app, and an ad hoc signature is unique to each build — so `build/afterPack.cjs` marks these builds (`Resources/update-mode` = `manual`) and they offer each new version as a DMG download instead of installing it (`manualUpdateFile` in `UpdateService.ts`, as for the `.deb`). The first build with a Developer ID updates itself again; users of an ad hoc build install it once by hand. macOS asks for the keychain password after each such install — tell users to choose *Always Allow*.
- Windows: unsigned, SmartScreen warns; updates still install (no publisher to check).
- Remove the variable once the certificates are in, so a missing secret stops a release again.

**Only some platforms:** set the variable `RELEASE_PLATFORMS`, e.g. to `mac` while there is no Windows certificate. The workflow then builds, checks and publishes only those apps. The server packages for Remote-SSH and the web bundle always go along. A platform left out has no download and no update feed in that release, so `releases/latest/download/Mindeck-Setup.exe` (or the Linux names) answers 404. Turn it off on the website first: mindeck-web `src/site.ts` → `platforms`. Leaving out a platform that an earlier release carried strands its users: their updater finds no feed in the new release.

Before anything is built, the workflow runs `npm run typecheck` and the unit tests (`npm run test:coverage`); the CD workflow does the same before it publishes the Docker image. Make both CI checks required for `main` and `develop` (Settings → Branches → branch protection) so nothing lands there untested.

## One-time setup

1. **Apple Developer Program** (99 $/year, approval can take 1–2 days): <https://developer.apple.com/programs/enroll/>
2. **Certificate:** in Xcode → Settings → Accounts → *Manage Certificates* → `+` → **Developer ID Application**. Export it from the Keychain as `.p12` with a password → `CSC_LINK` / `CSC_KEY_PASSWORD`.
3. **Notarization:** an app-specific password for the Apple ID → `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`.
4. **Windows:** an OV/EV code signing certificate (`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`) — or Azure Trusted Signing (cheaper, no hardware token): create a Trusted Signing account and certificate profile in Azure, an app registration with the signer role, and set the `AZURE_*` secrets.

## Each release

1. Bump `version` in `package.json` (e.g. `0.1.0` → `1.0.0`), commit, push.
2. Tag and push the tag — it must match `package.json`, the workflow checks:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

The tag must match `version` in `package.json` (and `package-lock.json`) — and carry no `-` for a release everyone gets.

3. The workflow runs the tests, builds the Remote-SSH / Dev Containers server packages (linux x64 + arm64, each started once as a check), then the four app jobs (macOS ~20 min with notarization) with the packages' SHA-256 baked in, checks that every download, feed and server package is there, and publishes the release (a tag with `-`, like `v1.1.0-beta.1`, becomes a pre-release — the updater skips those).
4. Check once on a second Mac and a Windows PC: download from the website, open — no Gatekeeper / SmartScreen warning — and sign in.
5. **Remote-SSH / Dev Containers** need nothing by hand: the release carries `mindeck-server-<version>-linux-x64.tar.gz` and `…-linux-arm64.tar.gz`. The app downloads the package for the remote machine's architecture from `releases/download/v<version>/` the first time it connects there (kept in `~/Mindeck/data/remote/`), checks it against the SHA-256 it was built with (`MINDECK_REMOTE_SHA256_X64` / `_ARM64`) every time before it installs it in `~/.mindeck-server/<version>` on the remote side — a package that was replaced, on GitHub or on disk, is refused. That also means a package can't be rebuilt and re-uploaded to an existing release: release a new version. (`npm run remote:bundle` builds them locally for dev runs, which check nothing.)

A manual run (Actions → Release → *Run workflow*) builds everything as workflow artifacts without publishing — to try a build before tagging.

## What the build bakes in

- `MINDECK_CLOUD_URL` / `MINDECK_CLOUD_KEY` → where the app checks the license, and the key it verifies entitlements with. A packaged app always enforces the license and ignores these variables at runtime.

- `MINDECK_GOOGLE_CLIENT_ID` / `MINDECK_GOOGLE_CLIENT_SECRET` / `MINDECK_MICROSOFT_CLIENT_ID` → Mindeck's registrations for the mail sign-in. In `npm run dev` the same variables count.

## Mail sign-in (Google, Microsoft)

Both are public clients (RFC 8252): the system's browser, a server on the loopback for the answer, PKCE. The refresh token stays on the user's computer, encrypted by the keychain.

- **Google** (console.cloud.google.com): a project, the Gmail API turned on, the consent screen with the scope `https://mail.google.com/`, credentials → OAuth client → type *Desktop app*. Its ID and "secret" (Google itself says it can't be kept secret in an app) go into the two settings. Until Google has verified the app, only up to 100 test users can sign in, and with a warning. The scope is a *restricted* one: verification is needed before the public launch.
- **Microsoft** (entra.microsoft.com): App registrations → New → *Accounts in any organizational directory and personal Microsoft accounts*; platform *Mobile and desktop applications* with the redirect `http://localhost`; delegated permissions `IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access`, `openid`, `email`, `profile`. No client secret.

## Local builds

```bash
npm run dist:mac:local  # on a Mac: release/Mindeck-mac-arm64.dmg for this Mac, Mindeck Cloud built in
npm run dist:win        # on Windows
npm run dist:linux      # on Linux, for the machine's architecture
```

`dist:mac:local` (`scripts/dist-mac-local.sh`) fetches the cloud's entitlement key itself and signs with a certificate from the keychain when there is one: Developer ID Application, else the free Apple Development one Xcode makes. The app then keeps one identity from build to build, and the keychain's *Always Allow* for its safe storage holds. Without a certificate it signs ad hoc, and macOS asks for the keychain password again after each build. The build isn't notarized, so Gatekeeper blocks it on other Macs.

Never `-c.mac.identity=null`: electron-builder flips the fuses inside Electron's framework binary, which breaks its signature. macOS then kills the unsigned app at launch (`SIGKILL (Code Signature Invalid)`). Ad hoc also needs the hardened runtime off, because its library validation wants a Team ID.

Set `MINDECK_CLOUD_URL` (e.g. `http://localhost:8080`) for a build against a local cloud.
