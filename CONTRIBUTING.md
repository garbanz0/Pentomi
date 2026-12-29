# Contributing to Pentomi

Start with a small example that shows the problem. A button, a click counter and two saved styles are usually enough. For a possible vulnerability, use [private reporting](SECURITY.md) before opening an issue or pull request.

## Report a bug or suggest a change

Search existing issues. If you find the same problem, add any new steps or version information there. Otherwise choose **New issue → Bug report** or **Feature request**.

Describe the expected result, the result you saw and the versions involved. For a restore problem, explain which style should change, which other elements share the rule and what happened after reload and undo. If an edit was unexpected, stop the preview, preserve a local copy and compare your changes before doing more writes.

Use **Try Sonora**, a copy of [Low Tide](examples/vanilla) or [Kiln](examples/kiln), or a new project with invented data. Keep real source, local paths, commit details, credentials, history databases and raw logs out of public issues. Crop and check any screenshot before attaching it.

## Check before pushing

Review `git diff --cached` and the commits you intend to push. Keep credentials, personal configuration and local data out of commits. Run a local secret scanner on your branch. The CI path check runs after a push and cannot prevent an initial disclosure. If a credential reaches a remote, revoke it with its provider and follow the [security policy](SECURITY.md).

## Make a change

1. Fork Pentomi, clone your fork and start a branch from `main`. Discuss large changes in an issue before writing a patch.
2. Use an Apple silicon Mac with the [build prerequisites](README.md). CI uses Node 22.24.0, Rust 1.93.1 and the selected Xcode Git. From the repository root, install the locked dependencies and Chromium.

   ```sh
   npm ci
   ./node_modules/.bin/playwright install chromium --only-shell
   cargo fetch --locked --target aarch64-apple-darwin --manifest-path crates/engine/Cargo.toml
   ```

3. Add a test that exposes the behaviour. Reproduce the problem before the fix, then run the same test again. For example, these checks cover repeated React components and standalone CSS restores.

   ```sh
   node --test --test-concurrency=1 tests/shared-safety.test.mjs tests/desktop-site-restore.test.mjs
   ```

4. Run the complete checks with port 5173 free. Packaging replaces the local build under `dist/`. Quit that copy of the app first.

   ```sh
   CI=1 npm run check
   npm run package:mac
   npm run test:archive
   ```

   The first command checks TypeScript, production output, the Rust engine and live browser scenarios. The archive check extracts a fresh local build and exercises the app, its menu and bundled runtime. No developer account or release credentials are required.

5. Review `git status` and `git diff --cached` after staging. Keep unrelated edits and generated output out of the patch. Document new runtime files in [the package manifest](scripts/mac-runtime.txt) and check dependency notices when adding a package.
6. Push the branch to your fork and open a pull request against `main`. Include reproduction steps, the reason for the fix and test results. Explain any untested case. Respond to review comments with changes on the same branch.

## Review a restore

Check that preview affects only the chosen instance. Inspect the exact source diff after confirmation and verify shared uses after a reload. Try the current click behaviour. Undo should restore the original bytes. A stale review must refuse a write when the file has changed. For Git changes, check that the branch, staged index and unrelated working edits stay intact.

Review workflow and dependency changes before approving a fork run. [CI](.github/workflows/checks.yml) uses a GitHub-hosted Mac with read-only repository access. Keep release keys, publishing credentials and deployment jobs out of that workflow. Treat fork code and its outputs as untrusted. Build any release separately from the reviewed commit.

## Contribution terms

By submitting a patch, you agree to contribute it under the [project licence](LICENSE). You keep your copyright. There is no separate contributor agreement. Only submit material you have the right to share. Identify third-party work and include its licence and required notices.
