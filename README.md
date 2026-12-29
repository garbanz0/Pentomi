# Pentomi

**Rewind an element’s style and keep its current behaviour.** Pentomi runs on your Mac. Select a button in a local preview, turn the dial to an earlier design and review the source change before you apply it. Undo restores the original bytes.

[Download the Mac beta](https://github.com/garbanz0/Pentomi/releases/tag/v0.9.0-beta.10) · [Build from source](#build-from-source) · [Try the dial](https://garbanz0.github.io/Pentomi/) · [Roadmap](ROADMAP.md)

[![The Pentomi dial around Kiln’s Add to bag button. Watch the 30-second walkthrough.](site/poster.jpg)](https://garbanz0.github.io/Pentomi/#watch)

In the [silent walkthrough](site/walkthrough.mp4), a shared CSS rule changes two pages. The new basket logic still works. [Read the steps and repeat the exercise](site/walkthrough.md).

## First rewind

Use an Apple silicon Mac with macOS 14 or later. Chrome is the primary test browser. The app and Sonora demo work offline without an account. The official beta is free.

1. Download the disk image and `SHA256SUMS` from the same [release](https://github.com/garbanz0/Pentomi/releases/tag/v0.9.0-beta.10). [Verify the download](docs/install.md) before opening it.
2. Open **Start Here.html** on the image, drag **Pentomi** to Applications, eject the disk and launch the installed app. If you built it locally, open `dist/Pentomi.app` instead.
3. Choose **Try Sonora**. In the browser click **Inspect**, select the play button and press **←** twice. The green square becomes a peach pill, then a cream circle. Hold **Space** to compare, then release it. To cancel instead of restoring, press **Esc**.
4. Choose **Review restore**, check the edit and confirm it. Reload and play a track. Inspect the button again and choose **Undo restore**. Stop the preview to discard the demo copy.

## Your own project

Start with a disposable copy and save open editor buffers. **Confirm restore writes to the file on disk.** The preview changes only the selected element. Shared styles can affect every matching use when restored, including uses on another page. Stop other tools that could write at the same time.

Choose **Open project** and select a trusted folder. **Start preview** begins recording supported styles. If you already have local commits, try **Scan Git history → Review import → Import designs**. For a connected project, open **Git history** first. GitHub access is unnecessary.

### What works

| Project | Try this | Limits |
| --- | --- | --- |
| Plain HTML, CSS and JavaScript | Choose the public folder containing `index.html`. Change a literal property such as `border-radius` in local CSS, save, wait for the version count to rise and reload. Select **Inspect → button → Rewind**. Review one declaration, confirm and undo in the Mac app. | No build step, router or server. Remote or generated styles, runtime-only elements, ambiguous selectors and unsupported values can be read-only. [Try Kiln](examples/kiln) or [Low Tide](examples/vanilla). |
| React 19, Vite 8, TSX and Tailwind 4 | Choose the project folder with dependencies installed. Change the root `className` of a named component in `src/` and save. Inspect it in the browser. Drag the ring anticlockwise. Review, confirm and undo on the dial. | Supports literal class strings and some conditional and helper expressions. Computed classes, arbitrary component trees and a changed identity can prevent a match. Old styles use today’s theme. |

The dial can also open at the pointer with **⌘P** after you enable the shortcut in the preview. It replaces Print in that tab. Undo retains up to ten steps per React file or per static website. A newer file edit can pause undo. Check the diff before continuing.

Git import reads up to 500 first-parent commits using the selected Xcode Git with `--no-lazy-fetch` support. Renames, missing objects, shallow checkouts and identity gaps limit recovery. Pentomi reads earlier styles without checking out or running old revisions. **Remove import** keeps live saves and undo history. Without Git, start recording new saves.

## Build from source

On an Apple silicon Mac, install Xcode Command Line Tools or Xcode with the macOS SDK, Git, **Node 22.24.0** with npm, and **Rust 1.93.1** with Cargo. Use the native arm64 toolchain. Check `uname -m`, `node -v` and `rustc --version`. Tests need port 5173 free. Installation downloads locked packages, Chromium and a checksum-verified Node runtime. No signing account, activation service or project-specific environment file is required.

```sh
git clone https://github.com/garbanz0/Pentomi.git
cd Pentomi
git switch --detach v0.9.0-beta.10
npm ci
./node_modules/.bin/playwright install chromium --only-shell
cargo fetch --locked --target aarch64-apple-darwin --manifest-path crates/engine/Cargo.toml
npm run package:mac
```

If you extracted the source archive, start at `npm ci` in its root. The local app is ad hoc signed. Keep it separate from the official download. Quit it before rebuilding. With the app closed, choose one way to launch it.

- For a separate trial library, run `open -n --env "PENTOMI_DATA_DIR=$PWD/dist/trial" "$PWD/dist/Pentomi.app"`.
- To use the standard library, run `open dist/Pentomi.app`.

For the React demo alone run `npm run demo` after installation. Open the local URL in the terminal. Press Control-C to stop. For the full checks run `CI=1 npm run check` and, after packaging, `npm run test:archive`. See [contributing](CONTRIBUTING.md) and the [code map](docs/architecture.md).

## Where your data goes

The preview listens on loopback. Use trusted folders. Pentomi runs the current Vite config and plugins for React. A static website should contain only public files. Site scripts run in your browser and may make their own network requests. Scripts on the preview page can observe styles and information displayed there.

Keep `~/.pentomi` private. It can contain project paths, styles, optional thumbnails, Git authors and subjects, full React files for undo and portions of website source. Removing a project from the list preserves its history. The demo uses a temporary copy. [Backup and recovery](docs/install.md#upgrade-or-roll-back) · [Private security reporting](SECURITY.md)

## Licence

Copyright © 2026 BLANCC LTD. Pentomi is free and open source under the [Mozilla Public License 2.0](LICENSE). See the [source and asset notices](NOTICE.md). Contributions use the same terms. Third-party components keep their licences.
