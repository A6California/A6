# Install A6 for Mac testing

This early test build is for Apple Silicon Macs (M1 or later) on macOS 13 or newer. It is not Developer ID signed or notarized. No Node, Terminal server, or source checkout is needed to run the packaged app.

## Download and install

1. Download `A6-mac-arm64-unsigned` from a successful `desktop-mac` run on GitHub Actions, or use the package shared by the A6 team. A private repository requires GitHub sign-in and repository access; its download links are not public.
2. Unzip the artifact. It contains a DMG, an alternative app ZIP, these instructions, `BUILD.txt` identifying the source commit, and `SHA256SUMS.txt`.
3. Quit A6. Open the DMG and drag A6 into Applications, replacing the previous app if present. Alternatively, unzip the app ZIP and move A6.app into Applications.
4. Open A6 from Applications. For an unidentified-developer warning, try System Settings → Privacy & Security → Open Anyway after the first launch attempt. See [Apple’s instructions](https://support.apple.com/en-us/102445).
5. If this trusted unsigned build shows the known “damaged” quarantine error, run the existing A6 workaround in Terminal:

```bash
xattr -cr /Applications/A6.app
open /Applications/A6.app
```

This workaround removes downloaded-file attributes from this app only. Use it only for a package you trust from the A6 team. Signing and notarization will remove the need for this unsigned-build workaround.

## Your files and keys

The default vault is `~/Documents/A6`. Keys stay in `~/Library/Application Support/a6/`, outside the vault. Canvas works without a key; add your own model key in Settings to test Muse. Replacing the app preserves those separate folders. A development preview using a different vault or app-data folder will not automatically migrate into this install.

If you previously ran `a6 serve`, stop that server before opening the packaged app: A6 otherwise attaches to the existing server on port 7340 and may show that checkout’s older UI.

## Verify and update

Optional download integrity check, from the extracted artifact folder:

```bash
shasum -a 256 -c SHA256SUMS.txt
```

Checksums detect accidental changes; they do not replace a trusted download source or Apple notarization.

To update, choose **A6 → Check for Updates…** and then **Update and Restart**. A6 downloads the newest release, checks it, replaces itself and opens again; your vault and keys are not touched. Builds from before that menu existed: download a newer build, quit A6, replace A6.app, then repeat the opening steps if macOS blocks it. Include `BUILD.txt`, your macOS version, and reproduction steps with feedback; never include model keys.
