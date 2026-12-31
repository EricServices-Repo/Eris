# Code signing Eris releases

Production publication waits for both platform builds. Eris v0.7.18 and v0.7.19 have explicit exceptions on
both platforms. Both Windows installers are built without certificates. The release job checks for
Authenticode status `NotSigned` and records `signing: unsigned` alongside asset hashes.
Both Apple Silicon apps use local ad hoc signing without Apple notarization. The job verifies
the code signatures, hardened runtime and entitlements, and records `signing: ad-hoc`.
Windows may show an unknown publisher warning and macOS may block opening the apps.
All other releases require the normal signing and notarization inputs.
The release workflow reads each platform's signing mode from `releaseSigning` in
`scripts/release-source.cjs`. The same policy governs artifact verification.

Use the protected `production-signing` GitHub environment with required reviewers and tag restrictions.
Store signing secrets there. Set its `WINDOWS_SIGNER_THUMBPRINT` variable to the signing
certificate's 40 hexadecimal thumbprint characters without spaces. Keep certificate
material out of logs and the repository. Before expiry, validate the replacement on a
private build, rotate the certificate, password and pin together, and confirm the Apple
team still matches. Revoke compromised credentials and suspend releases during rotation.

Local development packages (including unsigned builds) must stay outside production feeds.
CI checks both installers for Authenticode validity, the pinned signer thumbprint, current certificate validity, code-signing usage and timestamp. It checks the
app inside each Mac ZIP and mounted DMG for Developer ID, team, hardened runtime,
entitlements, timestamp, stapling and Gatekeeper acceptance. Before rollout, download
the quarantined Mac artifacts on a clean machine and install and launch on Windows as a
standard user. Record build hashes, OS, prompts and outcomes in the release evidence.

## Windows (Authenticode)

### 1. Get a certificate

- **OV** or **EV** code-signing certificate from DigiCert, Sectigo, SSL.com, etc.
- Certificate possession/signing does not by itself establish SmartScreen acceptance; the repository does not qualify download reputation or installation behavior.
- Export (or receive) a `.pfx` / `.p12` and password.  
  Cloud HSM / Azure Key Vault / DigiCert KeyLocker need a different CI integration — this doc covers a standard PFX.

### 2. Encode for GitHub Actions

On macOS/Linux:

```bash
base64 -i ErisWindows.pfx | tr -d '\n' > win-cert.b64
# Do not commit win-cert.b64 — only paste into a secret
```

On Windows (PowerShell):

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("ErisWindows.pfx")) | Set-Clipboard
```

### 3. Repo secrets (`EricServices-Repo/Eris`)

Set **either** pair:

| Secret | Value |
|--------|--------|
| `WIN_CSC_LINK` | Base64 of the `.pfx`, **or** `https://…` URL to the file, **or** a path if you restore it in the job |
| `WIN_CSC_KEY_PASSWORD` | PFX password |

**or**

| Secret | Value |
|--------|--------|
| `WINDOWS_CERT_PFX_BASE64` | Base64 of the `.pfx` |
| `WINDOWS_CERT_PASSWORD` | PFX password |

CI maps these to electron-builder’s `CSC_LINK` / `CSC_KEY_PASSWORD` on the Windows job only.

### 4. Verify a release build

On a Windows machine after installing or extracting the signed setup:

```powershell
Get-AuthenticodeSignature .\Eris-*-win-x64-setup.exe
# Status should be Valid
```

SmartScreen may still warn for a while on new publishers until reputation builds.

---

## macOS (Developer ID + notarize)

Already wired. Secrets:

| Secret | Value |
|--------|--------|
| `MAC_CERT_P12_BASE64` | Base64 of **Developer ID Application** `.p12` |
| `MAC_CERT_PASSWORD` | P12 password |
| `APPLE_ID` | Apple ID email |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password |
| `APPLE_TEAM_ID` | 10-character Team ID |

Local `npm run dist:mac` / `dist:dmg` force unsigned (`identity=null`). Use tagged CI releases for signed Mac builds.

```bash
codesign -dv --verbose=4 dist/mac-arm64/Eris.app
spctl -a -vv dist/mac-arm64/Eris.app
```

---

## Checklist

- [ ] Windows `WIN_CSC_*` or `WINDOWS_CERT_*` secrets set  
- [ ] Mac `MAC_CERT_*` + Apple notarization secrets set  
- [ ] Tag a release (`v*`) and confirm CI logs say signing is enabled  
- [ ] Confirm `Get-AuthenticodeSignature` / `codesign` / `spctl` on artifacts  

## Verification boundary

The release workflow selects configured certificate inputs and records signing state in per-platform provenance. Repository configuration does not establish that the secrets exist, a notarization succeeded, or an installed update was accepted by Gatekeeper/SmartScreen. Verify those properties on the actual artifact and target OS. Never commit certificate exports, passwords or local signing scratch files. See [release/update design](UPDATES.md) for immutable-source and manual-install fallback behavior.

## Independent acceptance evidence

The platform release manifest records the source, resolved tag, lockfile, asset hashes and successful signature checks. The configured signer identifier is uppercased, trimmed and hashed with SHA-256 before recording. A valid signature alone gives no evidence about installation or upgrades.

On each supported host, record the installer name and SHA-256 from the verified download. Prepare a separate JSON report with `platform` (`win` or `mac`), `tag`, `sourceSha`, `installer`, `sha256` and `checks`. Provide one distinct local log per check. Each entry needs `passed: true`, the relative filename `log`, and the file's `sha256`.

- `standardUserInstall` covers first launch as a standard user.
- `upgrade` covers an upgrade from the previous supported version and preservation of user data.
- `signerRotation` covers the expected identity transition and rejection of an unexpected signer.
- `staleFeed` checks rejection of stale update metadata.
- `rollback` covers recovery from a failed upgrade.

Run `node scripts/acceptance-evidence.cjs manifest.json report.json` with the logs beside the report. Store the validated result with the independent QA record. The validator checks report consistency and log hashes. The platform operator remains responsible for running and observing the checks.

## Private dependency review

Run `node scripts/dependency-inventory.cjs` for a normalized lockfile inventory. Supply a private JSON array of exported Dependabot alerts and an optional JSON ownership map as positional arguments. Keep those files and output private. Match open alerts by advisory, manifest, installed location and affected version. Review unresolved alerts separately. Ownership entries use the emitted `key` and may specify `owner`, `remediation`, `reason` and `exceptionUntil`. Exceptions expire and require a reason and owner.

Compare desktop candidates against the packaged files on each OS. Electron, build tooling and the retired worker have separate scopes. A lockfile inventory alone cannot establish shipped exposure or close alerts. Check the release source SHA and lockfile digest alongside CI results.
