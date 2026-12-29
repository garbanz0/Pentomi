import { readFileSync } from 'node:fs'

function text(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

// The mounted disk may be ejected while this guide is open. Keep all the
// assets in one file. Native radio buttons let the reader rewind offline.
function captures() {
  return ['Cream circle', 'Peach pill', 'Mint square'].map((label, i) => {
    const url = new URL(`./beta-guide/sonora-${i + 1}.jpg`, import.meta.url)
    return `<label>
      <input type="radio" name="save" aria-label="${label}, version ${i + 1}"${i === 2 ? ' checked' : ''}>
      <span>${label}</span>
      <img alt="" width="1120" height="880" src="data:image/jpeg;base64,${readFileSync(url, 'base64')}">
    </label>`
  }).join('')
}

export function betaGuide({ version, build, developerID, publisher }) {
  const release = `${text(version)} · Build ${text(build)}`
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>Start here · Pentomi ${release}</title>
<style>
:root {
  color-scheme: dark;
  --paper: #f2f5ee;
  --mint: #92edbe;
  --rule: #324d43;
  --soft: #bfcec6;
  --pine: #101d19;
  --peach: #ffbf91;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--pine);
  color: var(--soft);
  line-height: 1.6;
}
* { box-sizing: border-box }
body { margin: auto; width: min(1090px, 89vw); overflow-wrap: anywhere }
header, footer, .brand, nav { display: flex; align-items: center; flex-wrap: wrap }
header, footer { padding: 22px 0; gap: 14px 24px; justify-content: space-between }
header, section { border-bottom: 1px solid var(--rule) }
.brand { gap: 10px; font-size: 24px; font-weight: 680; color: var(--paper); letter-spacing: -.05em }
nav { gap: 0 24px; font-size: 14px }
a, .brand svg, em, .section-id, summary { color: var(--mint) }
a { text-underline-offset: .24em }
nav a { text-decoration: none; color: var(--soft); padding-block: 6px }
a:hover, summary:hover { color: white; text-decoration: underline }
:focus-visible, .shots input:focus-visible + span { outline: 2px solid white; outline-offset: 4px }
p, h1, h2, figure, ol, dl, dd { margin: 0 }
h1, h2 { font: 400 1em/1.03 Georgia, serif; color: var(--paper); text-wrap: balance }
h1 { font-size: clamp(54px, 7.5vw, 94px); letter-spacing: -.06em; margin: .2em 0 .3em }
h2 { font-size: clamp(34px, 4vw, 47px); letter-spacing: -.045em; margin: .36em 0 }
strong { color: var(--paper); font-weight: 600 }
section { scroll-margin-top: 12px; display: grid; padding: clamp(35px, 4.4vw, 59px) 0; grid-template-columns: 33% 1fr; gap: 5% }
.intro { grid-template-columns: 48% 52%; gap: 0; align-items: center; padding-block: clamp(20px, 3vw, 34px) }
.section-id { font-size: 12px; font-weight: 630; letter-spacing: .13em; text-transform: uppercase }
.lead { max-width: 385px; font-size: clamp(18px, 1.65vw, 21px); line-height: 1.5; text-wrap: pretty }
.start { display: inline-block; color: var(--pine); background: var(--mint); padding: 11px 21px; border-radius: 10px; font-weight: 650; margin-top: 1.5em; text-decoration: none }
.start:hover { color: var(--pine); background: #c1ffe0; text-decoration: none }
.small, footer, figcaption { font-size: 14px }
figure { text-align: center; position: relative }
figure::before { content: ""; position: absolute; inset: 0 0 12%; background: radial-gradient(ellipse, #224735, transparent 72%) }
.shots { position: relative; display: flex; justify-content: center; gap: 4px; padding-top: 79% }
.shots input { position: absolute; width: 1px; height: 1px; clip-path: inset(50%) }
.shots span { display: flex; align-items: center; gap: 8px; padding: 10px clamp(9px, 1.2vw, 16px); font-weight: 520; font-size: 14px; cursor: pointer; border-radius: 9px }
.shots span::before { content: ""; display: block; width: 12px; height: 12px; background: #fff6e9; border-radius: 50% }
.shots label:nth-child(2) span::before { width: 18px; height: 10px; background: #ffac76; border-radius: 6px }
.shots label:nth-child(3) span::before { background: #8cffc4; border-radius: 3px }
.shots label:hover span { background: #ffffff0d }
.shots :checked + span { background: #95f4c619; color: var(--mint); box-shadow: inset 0 0 0 1px #95f4c64d }
.shots img {
  position: absolute; inset: 0; width: 100%; height: auto; pointer-events: none; opacity: 0;
  mix-blend-mode: screen; filter: contrast(1.16);
  mask-image: linear-gradient(transparent 2%, black 10%, black 87%, transparent 93%),
    linear-gradient(90deg, transparent, black 18%, black 82%, transparent);
  mask-composite: intersect;
}
.shots :checked ~ img { opacity: 1 }
figcaption { margin-top: 10px }
ol { padding-left: 1.45em }
li { padding-left: .4em }
li::marker { color: var(--mint); font-weight: 600 }
li + li, p + p, ol + p, p + ol, details p, details + ol { margin-top: .78em }
details, details + p { margin-top: 1.1em }
summary { cursor: pointer; font-weight: 550; padding-block: .28em }
details + details { margin-top: .24em }
.notice { padding-left: 17px; border-left: 2px solid var(--peach) }
.notice strong { color: var(--peach) }
.origins { font-size: 14px; margin: 28px 0 0 6px; padding-left: 20px; border-left: 1px solid var(--rule) }
.origins dt { position: relative; color: var(--paper); font-weight: 600 }
.origins dt::before {
  content: ""; position: absolute; width: 12px; height: 12px; top: .34em; left: -27px;
  background: var(--pine); border: 1px solid var(--mint); border-radius: 50%;
}
.origins dt:nth-of-type(2)::before { border: 3px double var(--mint) }
.origins dt:last-of-type::before { border-radius: 1px; transform: rotate(45deg) scale(.83) }
.origins dd + dt { margin-top: 14px }
code, kbd { color: var(--paper); font: .91em/1.4 ui-monospace, monospace }
kbd { border: 1px solid #587068; border-radius: 5px; padding: 2px 5px }
footer { padding-bottom: 46px }
@media (max-width: 800px) {
  section { display: block }
  .intro { display: grid; grid-template-columns: 1fr; text-align: center }
  .lead, figure { margin-inline: auto }
  figure { width: min(100%, 415px); margin-top: 8px }
  .intro h1 { font-size: min(16vw, 74px) }
  h2 { margin: .2em 0 .6em }
  .origins { margin-block: 0 1.5em }
  nav { gap: 0 16px }
}
@media (max-width: 480px) {
  nav { justify-content: space-between; width: 100%; gap: 6px }
  .shots span { font-size: 12px; padding-inline: 6px; gap: 4px }
  header { gap: 6px; padding: 14px 0 }
}
@media (max-width: 375px) { .shots span::before { display: none } }
@media (prefers-reduced-motion: no-preference) {
  .shots img { transition: opacity .18s ease-in-out }
}
</style>
</head>
<body id="top">
<header>
  <div class="brand">
    <svg width="26" height="29" viewBox="0 0 26 29" fill="currentColor" aria-hidden="true">
      <g transform="translate(5 1) skewX(-11)">
        <rect width="8.5" height="8.5" rx="2"/><rect x="10" width="8.5" height="8.5" rx="2" opacity=".55"/>
        <rect y="10" width="8.5" height="8.5" rx="2" opacity=".7"/><rect x="10" y="10" width="8.5" height="8.5" rx="2"/>
        <rect y="20" width="8.5" height="8.5" rx="2" opacity=".46"/>
      </g>
    </svg>Pentomi
  </div>
  <nav aria-label="Setup"><a href="#install">Install</a><a href="#sonora">Demo</a><a href="#website">Website</a><a href="#project">React</a><a href="#git">Git</a><a href="#feedback">Feedback</a></nav>
</header>
<main>
  <section class="intro">
    <div>
      <div class="section-id">Open source beta · ${release}</div>
      <h1>Your first<br><em>rewind.</em></h1>
      <p class="lead">Rewind Sonora’s play button. Then try an earlier design on your own HTML website or React app.</p>
      <a class="start" href="#install">Set up Pentomi ↓</a>
    </div>
    <figure>
      <div class="shots" role="radiogroup" aria-labelledby="caption">${captures()}</div>
      <figcaption id="caption">Choose a save to see Sonora’s play button change.</figcaption>
    </figure>
  </section>
  <section id="install">
    <div><div class="section-id">01 · Setup</div><h2>Install on Mac</h2></div>
    <div>
      <p><strong>Apple silicon · macOS 14 or later.</strong> Use a recent version of Chrome. The demo requires no account, payment or developer tools.</p>
      ${developerID ?
        `<p>Check that you expected this download. The app is signed by <strong>${text(publisher)}</strong> and notarised by Apple. If macOS shows a different developer or cannot verify Pentomi, stop and check the release page.</p>` :
        `<p class="notice"><strong>Private build with an ad hoc signature.</strong> It has no Apple Developer ID or notarisation. Only proceed if you expected this file, trust the sender and independently verified the disk image’s SHA-256.</p>
      <details>
        <summary>How to check the download</summary>
        <p>Ask the sender for the SHA-256 through a separate trusted channel. In Terminal, type <code>shasum -a 256</code> followed by a space. Drag the downloaded <code>.dmg</code> file into Terminal and press Return. Compare all 64 characters. If they differ or you cannot confirm the source, stop.</p>
      </details>`}
      <ol>
        <li>In the disk image, drag <strong>Pentomi.app</strong> to <strong>Applications</strong>. Keep this guide open and eject the disk image in Finder.</li>
        <li>Open <strong>Pentomi</strong> from Applications.</li>
      </ol>
      <p>Stop if macOS reports damage or malware. Check the download source or ask your administrator for help.</p>
      ${developerID ? '' : '<p>If macOS cannot verify the developer, follow <a href="https://support.apple.com/en-gb/102445" target="_blank" rel="noopener noreferrer">Apple’s guidance</a>. Only after verifying this copy and accepting the risk, use <strong>System Settings → Privacy &amp; Security → Open Anyway</strong> for Pentomi if offered.</p>'}
    </div>
  </section>
  <section id="sonora">
    <div><div class="section-id">02 · Demo</div><h2>Rewind a button</h2></div>
    <div>
      <ol>
        <li>Choose <strong>Try Sonora</strong> on the Dashboard. The music player opens in your default browser. To use Chrome, copy the link beside <strong>Open preview</strong> and paste it into Chrome on this Mac.</li>
        <li>Click <strong>Inspect</strong>, then the play button. Drag the glowing ring anticlockwise or press <kbd>←</kbd> twice. The mint square becomes a peach pill, then a cream circle.</li>
        <li>Hold <kbd>Space</kbd> to see the latest style. Release to return to the cream circle. To cancel instead, press <kbd>Esc</kbd>.</li>
        <li>Choose <strong>Review restore</strong>. Check the change in <code>Player.tsx</code>, then choose <strong>Confirm restore</strong>. Reload and click Play. The cream button should play music.</li>
        <li>Inspect the same button and choose <strong>Undo restore</strong> to bring back the mint square.</li>
      </ol>
      <details><summary>Compare designs in the Mac app</summary>
        <p>Keep Sonora running. In Pentomi, choose <strong>PlayButton</strong> or <strong>AlbumArt</strong> and select two saves. Try <strong>Split view</strong> and drag the divider. The demo captures thumbnails automatically.</p>
      </details>
      <details><summary>Keyboard shortcuts and the walkthrough</summary>
        <p>In the keyboard menu beside Inspect, turn on <strong>⌘P</strong> to inspect the component under the pointer. It replaces Print only in this preview. You can enable <strong>Dial sound</strong> here too.</p>
        <p>To bring back the prompts, choose <strong>How it works → Show walkthrough</strong> in Pentomi.</p>
      </details>
      <p class="small">Hide Pentomi with <kbd>⌘H</kbd> to keep recording. Use the menu bar icon to return or stop. Closing the window quits Pentomi. Stopping or switching previews clears Sonora’s temporary copy and its history.</p>
    </div>
  </section>
  <section id="website">
    <div><div class="section-id">03 · Plain HTML, CSS and JavaScript</div><h2>Try your website</h2>
      <p>Using React? <a href="#project">Go to React setup</a>.</p>
    </div>
    <div>
      <p>Use a copy of a trusted static site. Choose <strong>Open project</strong> and select the public folder containing <code>index.html</code>. Keep private files outside it. Pentomi runs a local preview. You don’t need npm, a GitHub login or a change to your live website.</p>
      <p class="notice"><strong>Save all editor changes first.</strong> A confirmed restore edits a real file. Your site’s current scripts run in the browser and may contact external services.</p>
      <ol id="website-record">
        <li>If you already committed a design, <a href="#git">look in Git first</a>. Otherwise choose <strong>Start preview</strong> or <strong>Switch preview</strong>. Find a button with a style like <code>border-radius: 4px</code> in a local stylesheet. Try changing it to <code>20px</code>, save and reload with <kbd>⌘R</kbd>.</li>
        <li>Click <strong>Inspect</strong>, select the button and choose <strong>Rewind</strong>. Press <kbd>←</kbd> to see the old corners on that button. Hold <kbd>Space</kbd> to compare. Use the arrow beside the shortcut if the toolbar covers a link.</li>
        <li>Choose <strong>Review restore</strong> and switch to Pentomi. Choose one declaration. Check its file and the before and after values. An inline style edits that element alone. A shared rule can change every match, even on another page. Review the estimates and tick <strong>Apply to all matches</strong> only if you want that.</li>
        <li>Choose <strong>Confirm restore</strong>, reload the site and try the button. Check that your current JavaScript still works. In Pentomi, choose <strong>Undo restore</strong>, review the reverse change, choose <strong>Confirm undo</strong> and reload.</li>
      </ol>
      <details><summary>What if I can’t rewind or undo?</summary>
        <p>Wait for two versions, reload and reselect the original element. A generated element, ambiguous source, variable or missing stylesheet may prevent a restore. Try a simple colour or spacing value in saved HTML or local CSS. JavaScript logic stays current.</p>
        <p>Start the preview to undo up to ten restores per website, newest first. Undo pauses if the edited file has changed. Check your changes before continuing.</p>
      </details>
    </div>
  </section>
  <section id="project">
    <div><div class="section-id">04 · React</div><h2>Try your React app</h2></div>
    <div>
      <p>Use a disposable copy of a trusted <strong>React 19</strong> app with <strong>Vite 8</strong>, <strong>Tailwind CSS 4</strong> and TSX under <code>src/</code>. Install its dependencies first. To try Git, use a checkout with local commits.</p>
      <p class="notice"><strong>Save all editor buffers before confirming.</strong> Preview affects one instance. Restore writes to the source file and changes every matching use, including those on other pages.</p>
      <p>Choose <strong>Open project</strong> (<kbd>⌘O</kbd>), select the folder containing <code>package.json</code> and check the results. If the component has changed in Git, <a href="#git">try a committed design</a> before starting the preview.</p>
      <p><strong>No Git or no matches?</strong> Record a new save instead.</p>
      <ol id="record">
        <li>Choose <strong>Start preview</strong>. This runs the project’s own Vite configuration. If Sonora is running, choose <strong>Switch preview</strong>.</li>
        <li>Inspect a named component with a literal <code>className</code> on its HTML root. Change the classes and save. Wait for the version count to increase, then edit just the label and save again.</li>
        <li>Rewind one style. In the review, check the file, line and classes. For repeated buttons, use <strong>Show matches</strong> when available to visit the affected instances on this page.</li>
        <li>Confirm the restore. Check the source diff and make sure your newer label survived. Undo and compare the file with your last manual save.</li>
      </ol>
      <details><summary>How does undo work?</summary>
        <p>Pentomi keeps up to ten undo steps per file across restarts. Undo the most recent restore first. If you edit the file, <strong>Undo paused</strong> protects your changes. Review a new restore to start a fresh undo history.</p>
      </details>
      <details><summary>Save thumbnails, names and pins</summary>
        <p>Click the version count to name or pin a save. Names and pins stay with the project on this Mac. Thumbnails start off in your projects. <strong>Save thumbnails → Enable capture</strong> records images for the selected style branch. Images may contain private content. Use only with non-sensitive components.</p>
        <p>Choose <strong>Thumbnails on → Stop and clear</strong> to remove those images and keep the saved styles.</p>
      </details>
      <details><summary>Missing styles or components?</summary>
        <p>Live recording starts with the preview. Rapid changes can appear as a single save. In Inspect, select the skipped count for an explanation of unsupported styles. For a custom Tailwind entry, stop the preview and set its relative CSS path in <strong>Project settings</strong>.</p>
      </details>
    </div>
  </section>
  <section id="git">
    <div>
      <div class="section-id">05 · Git history</div><h2>Find a past design</h2>
      <dl class="origins" aria-label="Dial markers">
        <dt>Git</dt><dd>A design from a commit.</dd>
        <dt>Saved + Git</dt><dd>A recorded save linked to a commit.</dd>
        <dt>Saved</dt><dd>A style recorded during preview.</dd>
      </dl>
    </div>
    <div>
      <p>Open your local checkout. Look for an element whose CSS changed or a React component whose root classes changed. Pentomi tries earlier styles with today’s content and behaviour. It never checks out or runs the old code.</p>
      <ol>
        <li>In project setup, choose <strong>Scan Git history</strong>. For a connected project, open <strong>Git history</strong> first. If there’s nothing to import, try a <a href="#website-record">website style edit</a> or <a href="#record">record a new save</a> in React.</li>
        <li>Choose <strong>Review import</strong> if shown. Check the branch or commit, dates, matches and storage estimate. <strong>Import designs</strong> saves the styles, commit IDs, dates, author names and subjects on this Mac. It leaves your files and Git history unchanged. Stay on the same branch while it saves.</li>
        <li>Choose <strong>View history → Start preview</strong>. On a website, check the commit in Pentomi. Use <strong>Inspect → Rewind</strong> in the browser to find the Git design. <a href="#website">Review and undo in Pentomi</a>.</li>
        <li>In React, inspect the component and click the version count to search by hash, author, date or subject. Select a design, save editor changes, choose <strong>Review restore</strong> and check the TSX diff and matches. Confirm, reload and try it. Inspect again to choose <strong>Undo restore</strong> or <strong>Undo all</strong>.</li>
      </ol>
      <details><summary>Why is a design missing?</summary>
        <p>If Git is unavailable, check that the selected Xcode or Command Line Tools include Git with <code>--no-lazy-fetch</code> support. You can still record new saves without it.</p>
        <p>Start with <strong>What was skipped</strong> if shown. Pentomi needs a matching element or component at the same path. It skips uncertain matches, including repeated anonymous elements when the HTML changes. Use unique IDs for important controls. A label or handler edit alone adds no new design.</p>
        <p>The scan follows the first parent through up to 500 local commits, 4,000 file revisions and 32 MiB of unique committed source. Website history uses tracked HTML and linked local CSS. <strong>Partial scan</strong> means a limit was reached or revisions were skipped. A shallow clone can only show local history. Pentomi never fetches missing commits.</p>
      </details>
      <details><summary>Refresh, retry or remove an import</summary>
        <p>Open <strong>Git history</strong>, scan again and choose <strong>Refresh import</strong> if new designs appear. While recording, <strong>Stop and import</strong> or <strong>Stop and refresh</strong> ends the preview first. Restart it afterwards.</p>
        <p>If a review expires or an import stops unexpectedly, check the saved history and scan again. Return to the original branch if the histories differ.</p>
        <p><strong>Remove import</strong> deletes Git-only versions and their names, pins and thumbnails. Linked saves lose their commit details. Recorded styles, undo history and source edits remain.</p>
      </details>
      <details><summary>How private are these previews?</summary>
        <p>Use trusted projects only. Site scripts share the preview and can see recorded style data. Website commit names and messages stay in the Mac app. The React inspector shows commit details in the browser. A <strong>Recreated</strong> React thumbnail may include text and pictures visible today.</p>
      </details>
    </div>
  </section>
  <section id="feedback">
    <div><div class="section-id">06 · Feedback</div><h2>What surprised you?</h2></div>
    <div>
      <p>In Pentomi, choose <strong>Beta feedback</strong> → <strong>Copy feedback template</strong>. Use the prompts in a <a href="https://github.com/garbanz0/Pentomi/issues/new/choose" target="_blank" rel="noopener noreferrer">GitHub issue</a>. Report security concerns privately. Nothing is sent automatically.</p>
      <p>Find <a href="https://github.com/garbanz0/Pentomi/tree/v${text(version)}-beta.${text(build)}" target="_blank" rel="noopener noreferrer">source and licence</a> on GitHub. Offline copies of the licence and credits are in Pentomi.app under Contents/Resources.</p>
      <p>How did installation go? Roughly how long did it take to rewind and to connect your own project? Could you find the design you expected in Git? Tell us the first confusing step and whether restore and undo worked. Remove commit details, names, paths, code, logs and credentials before sending.</p>
      <details><summary>Local data and removal</summary>
        <p>Quit Pentomi and move the app to the Bin. Project edits remain on disk. Settings, history, images and full source copies for undo remain in <code>~/.pentomi</code>. Keep this folder private. Deleting it permanently removes history and undo for all projects.</p>
      </details>
    </div>
  </section>
</main>
<footer><span>Pentomi ${release} · Apple silicon</span><a href="#top">Back to top ↑</a></footer>
</body>
</html>`
}
