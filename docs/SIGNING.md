# Code signing Eris releases

Production publication waits for both platform builds and fails on missing signing inputs.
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
