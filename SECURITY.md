# Security policy

## Report a vulnerability privately

Sign in to GitHub. From the Pentomi repository, open **Security and quality → Advisories → Report a vulnerability**. Follow [GitHub’s private reporting instructions](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).

If the button is missing, open a blank issue titled **Request for a private reporting channel**. Ask only how to contact the maintainers privately. Wait for a private channel before sharing details. Keep sensitive information out of public issues, pull requests, branch names, commits and CI logs.

In the private report, include the following where available.

- The affected Pentomi version or public revision, macOS version, browser and project type.
- The impact and any conditions required for the issue to occur.
- Minimal steps using a disposable example with fictitious data, including what you expected and what happened.
- Whether the issue affects preview, stored history, Git import, source changes, the installer or another area.

Keep production data, credentials, unrelated source, full logs and local databases private even in the advisory. If a write was unexpected, stop the preview and preserve a copy locally. If a credential was exposed, revoke or rotate it with the issuing service.

## What happens next

Maintainers triage reports against the latest release and `main`. If you observed a problem in an older build, include its version. You can report it without trying a potentially harmful operation again. Maintainers should acknowledge the report in the private channel, confirm scope on a disposable project, test a fix and coordinate disclosure and credit with the reporter. Publish affected versions, mitigations and the fixed version once the fix is available.

## Working with local projects

Only open trusted folders. The Mac app limits inherited environment variables for preview workers. This is not a sandbox. A project can still read its own environment files and other files accessible to your account. A React preview executes the project's Vite configuration and plugins. A static preview serves files under the selected public folder. The browser runs the site's JavaScript, which can contact external services. Keep confidential files outside the public folder. Git ignore rules only affect Git. They do not define what a preview can serve.

Treat `~/.pentomi/` and any custom `PENTOMI_DATA_DIR` as private. They can contain file paths, source history, screenshots and Git metadata. Save editor buffers before reviewing a change and check which elements share the definition. Report unexpected access to files or data outside the intended scope privately.
