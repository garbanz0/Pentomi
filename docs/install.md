# Install or recover Pentomi

Use an Apple silicon Mac with macOS 14 or later. The beta is free. The app works with local folders. It needs no GitHub account or project credentials.

## Verify the official Mac download

1. Go directly to the [project release](https://github.com/garbanz0/Pentomi/releases/tag/v0.9.0-beta.10). Check the repository name, version and publisher. Download `Pentomi-0.9.0-beta.10-arm64.dmg` and `SHA256SUMS`. Look for that exact file name, including the build number. If you are building locally, follow the [source instructions](../README.md#build-from-source).
2. In the download directory, run the commands below. Compare the 64 characters with the matching entry on the release page. A checksum verifies the bytes against that reference. Check the publisher separately.

   ```sh
   shasum -a 256 Pentomi-0.9.0-beta.10-arm64.dmg
   grep '  Pentomi-0.9.0-beta.10-arm64.dmg$' SHA256SUMS
   ```

3. Open the image, read **Start Here.html**, drag the app into Applications and eject. The app inside the official image carries a Developer ID signature from **BLANCC LTD** and a stapled Apple notarisation ticket. The outer disk image has no separate signature. You can check the app before launching.

   ```sh
   codesign --verify --deep --strict /Applications/Pentomi.app
   codesign -dv --verbose=4 /Applications/Pentomi.app 2>&1 | grep '^Authority='
   spctl --assess --type execute --verbose=2 /Applications/Pentomi.app
   ```

4. Look for **Developer ID Application: BLANCC LTD** and **Notarized Developer ID**. If the digest, version or identity differs or macOS reports damage or malware, stop. Keep system protections enabled. Use [private reporting](../SECURITY.md) for suspected tampering.
5. Launch and choose **Try Sonora**. Follow the [first rewind](../README.md#first-rewind). The expected version is **0.9.0 (10)**. Open **Beta feedback** to see the build number.

## Upgrade or roll back

Quit Pentomi and stop its previews. Save open buffers. Back up the project, including any uncommitted work, and keep the previous trusted app or its installer. Copy `~/.pentomi` to a private backup while Pentomi is closed. Skip that step on a first installation. If you set `PENTOMI_DATA_DIR`, use that directory instead. The backup can include complete project source, images and Git metadata.

After replacing the app, check a disposable copy before opening your active project. Verify the project list, history, preview and undo. The prior 0.8.0 beta and this version both use the same default local library.

If you need to revert, quit again. Preserve a separate copy of the newer library. Restore the old app and its matching library backup together. Replacing the app leaves your project edits on disk. Compare them separately with the project backup. Never apply an old undo journal to a different checkout. If an edit looks wrong, stop writing and keep a copy for investigation.

## Troubleshooting

- **No Git history**. Use a local checkout with commits and Xcode Git supporting `--no-lazy-fetch`. You can save a new style while previewing without Git.
- **No second version**. Change a supported literal style, wait for recording, then reload a static page. Label and handler edits alone add no style versions.
- **No restore available**. Some previews cannot be mapped to one safe edit. Check the file, selector and active state. Save the editor buffer and inspect again.
- **Uninstall**. Quit and remove the app. Your projects and local history remain. Deleting the library permanently removes saved versions and undo data.
