# Following a restore through Pentomi

## Preview and recording

- [Mac host](../apps/mac/Pentomi.m) opens a native WebKit window and menu. The [interface](../apps/mac/ui/app.jsx) sends requests to a [local supervisor](../apps/mac/manager.mjs). The supervisor keeps a single preview active and stops it on shutdown.
- [Project detection](../apps/mac/project-type.mjs) distinguishes a static site from a React app. A preview runs current project code. Choose a trusted checkout. A site folder should contain only public files.
- [React integration](../packages/vite-plugin/src/index.ts) instruments development previews. [Discovery](../packages/vite-plugin/src/discovery.ts) identifies source files. The [Rust engine](../crates/engine/src/main.rs) parses TSX, keeps SQLite timelines and reviews writes. The [production check](../tests/production.test.mjs) looks for instrumentation in a normal build.
- For static sites, the [preview server](../apps/mac/site-preview.mjs) serves permitted local files. The [recorder](../apps/mac/site-recorder.mjs) records style changes on disk. The [browser trace](../apps/mac/site-trace.mjs) compares loaded styles with the parsed CSS. Shared rules can affect more than the selected element.

## History, review and undo

The [Git reader](../apps/mac/git.mjs) uses the local repository. The [React](../apps/mac/git-designs.mjs) and [website](../apps/mac/site-git-scan.mjs) scanners plan an import before the user confirms. Reviewed imports keep the current working version. A shallow checkout can limit results.

In React, review the [class edit](../packages/vite-plugin/src/client/RestoreReview.tsx) in the preview. The engine [checks the target](../crates/engine/src/write.rs) before writing. The [shared component test](../tests/shared-safety.test.mjs) covers successive undo operations.

In a website, the browser requests a review. The supervisor [prepares the change](../apps/mac/site-review.mjs), the user confirms in the Mac interface, and [the writer](../apps/mac/site-write.mjs) checks the expected bytes. Follow [Kiln](../tests/desktop-site-compatibility.test.mjs) through Git recovery, shared CSS, reload and undo.

## Packaging and website

[Packaging](../scripts/package-mac.mjs) builds the Rust executable, Mac host and interface, copies [runtime files](../scripts/mac-runtime.txt) and installs the embedded Node runtime with its checksum verified. The local app uses an ad hoc signature. Signing and notarisation of official builds happen outside contributor CI.

The static [website](../site/index.html) uses three sample states. The dial artwork and pointer handling come from the same TypeScript sources as the inspector. Run `node scripts/site-dial.mjs` after changing those sources, then `node scripts/site-dial.mjs --check`. Preview with `python3 -m http.server 4173 --bind 127.0.0.1 --directory site`. The recorded walkthrough runs actual project files.
