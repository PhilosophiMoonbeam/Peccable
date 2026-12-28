# Quality and evidence

Use when inspecting interface changes, reviewing design and implementation, or determining supportable claims. Quality is ordinary design work, not a separate mode requiring a user request. Follow assignment permissions and check restrictions; this guidance does not override planning-only, read-only, or edit-only boundaries.

## Establish available evidence

- Identify the target route/screen, relevant components, requested outcome, supported platforms, and changed states.
- Use existing project runtime and inspection tools when authorized; this skill requires no downloaded engine, detector, account, or private service.
- Prefer the documented local workflow over a second environment.
- Distinguish development-preview evidence from the delivered build. When delivery behavior is in scope and the project's build preview is available and authorized, inspect that artifact; otherwise name the unverified delivery behavior.
- Do not deploy for a preview or use production data to prove a control works.

Distinguish evidence types:
- **Source evidence:** a semantic element, handler, token, layout rule, or state branch exists in the implementation.
- **Rendered evidence:** the current implementation displays correctly in a named runtime, viewport/device, theme, and state.
- **Behavioral evidence:** an exercised interaction produces the expected transition, focus movement, recovery, or result.
- **Measured evidence:** a contrast calculation, accessibility-tree observation, profile, or other tool result with its scope identified.
- **Inference:** a plausible, unobserved conclusion. Label it; do not present it as fact.

Qualify measurements inferred only from source. An unresolved CSS custom property leaves the affected measurement unknown; do not substitute a guessed value and report it as a measurement or defect.

A clean scan covers only checks completed on the named target. Report skipped, unsupported, or incomplete runtime measurements as not measured, with the affected scope and reason. Zero findings does not clear an unchecked element or state. When comparing runs, disclose material changes to targets, contexts, rules, and exclusions. Fewer findings under reduced coverage do not prove a fix.

Recheck an earlier finding at its affected location and state before calling it resolved. Omission from a later review does not prove a fix; if you cannot recheck, leave the finding unverified. Do not wait for a recheck to act on a reported defect.

Separate a newly observed issue from an introduced regression. Without relevant before-state evidence, leave attribution unknown. Unknown origin neither proves a regression nor authorizes unrelated repairs; assess in-scope blockers on their impact.

Existing screenshots or visual-regression fixtures can establish incumbent appearance when their route, state, theme, and freshness are known. Compare them with current components, assets, and tokens; stale captures cannot resolve conflicts with the implementation.

When the assignment designates a supplied or accepted design comp as the visual target, treat it as fixed until new user direction authorizes a changed target. A mood image, inspiration, or evidence of an incumbent interface does not become a mandated target merely because it was supplied. Preserve the designated reference as supplied; correct the build or assets rather than edit or regenerate the reference to make a mismatch pass. Carry out authorized work, including authorized target changes, without an extra approval step or introducing a hidden target copy or new state. A comp expresses intent, not proof of a matching running interface.

An accepted viewport settles its intentional local visual choices; do not reopen them for routine approval. Those choices remain subordinate to required behavior and later explicit user direction. Acceptance does not establish other viewports, the rest of the page, other states, accessibility, or functionality. Dropped content or a changed build requires fresh evidence.

## Translate designated references

- Map each scoped reference region to layout and component relationships: content width, alignment, type scale and wrapping, spacing, control dimensions, image crop, and repeated treatments. Account for image scaling; a pixel in a resized capture is not automatically a CSS pixel.
- Use legible reference copy when it is authorized content. Resolve unclear text against available content sources; generated names, testimonials, prices, and metrics are not factual authority.
- Compare corresponding reference and rendered regions at matching viewport, theme, and state. If the overview hides differences in type, material, or control treatment, compare the corresponding details at comparable display scale. Correct structural discrepancies before local decoration; resolve unseen responsive and interaction behavior from project requirements rather than treating a static image as a complete specification.
- Compare media with its designated target for subject, placement, scale, palette, and visual treatment. Correct drift against scoped requirements rather than treating a decodable file as a fidelity pass.
- For transparent media, verify real alpha rather than a painted checkerboard. Inspect composites on light and dark grounds: intended solid paint stays opaque, interior holes reveal the background, and fine edges avoid halos. Check glass and soft shadows for convincing translucency; partial alpha alone does not establish it.

## Inspect rendered output

- For web work, inspect the current surface at representative desktop and mobile widths, including the user's reported width and content-driven breakpoints implicated by the change.
- For native work, inspect a running app on relevant shipped device classes and operating systems with an available simulator, emulator, or physical device.
- Desktop browser rendering is not native-app evidence; a resized viewport is layout evidence, not a physical-device test.

Use real content, loaded fonts/assets, and representative data. Inspect the opening composition and the rest of the scoped surface.
Before trusting inspection or a capture:
- Confirm the route/screen, viewport, theme, and state are the intended ones, and that the intended interface is displayed rather than an incidental bot challenge, login screen, network failure, or server error. Requested error or denied states remain legitimate inspection targets.
- If the intended interface is unavailable, report the missing observation, not a clean result.
- Bind findings to the element and state actually observed, not just a selector. If content moves, disappears, or is replaced before confirmation, preserve the original observation separately from the unverified current result; do not transfer evidence to a replacement or infer a fix from disappearance. Reobserve only when tools and assignment authority permit.
- Allow loading and entrance motion to settle; separately inspect intentional loading or motion states when relevant.
- Open the capture and check for blank regions, missing assets, clipping, wrong scroll position, and mislabeled screenshots.
- If a capture omits or misrepresents the relevant state, observe it directly or recapture it when authorized. A clipped capture does not establish a clipped layout. If a valid capture shows an interface defect, fix the interface.
- Verify required assets appear in their intended roles; source references or concealed pixels do not establish rendered presence.
- Judge visibility against the authorized treatment, including subtle art, cropping, gradients, SVG, and low opacity. A visual target alone does not mandate a particular asset.
- Capture the whole scoped surface or its important regions, not only the flattering first viewport.
- Exclude temporary inspector overlays and chrome from product captures.
- Stitched or altered captures do not establish unmodified scroll behavior. Disclose hidden or repositioned product elements and uncaptured regions; inspect affected sticky controls and overlaps in an unmodified viewport when that behavior is in scope and inspection is authorized. Hiding product elements is not a fix.

Name runtime and context precisely: for example, “Chromium at 1440 and 390 CSS pixels; pointer and synthesized touch,” not “tested on desktop and iPhone.” Emulated Chromium touch proves neither Safari behavior nor real-device ergonomics; name untested contexts. A screenshot cannot prove submission, dragging, keyboard operation, screen-reader behavior, or data persistence.

### Optional UI evidence CLI

Use `scripts/evidence.mjs` for repeatable measurements or viewport captures. Run `capture` and `inspect` only against a trusted, authorized loopback HTTP fixture (`127.0.0.1`, `localhost` using IPv4, or `[::1]`). The tool forwards browser HTTP GET and HEAD requests only to the planned origin. This is not a security sandbox or a no-write guarantee: even a GET can change server state. Keep secrets out of plans, output, and captures. Report blocked dependencies and resulting gaps.

Set `SKILL_DIR` to the installed `peccable` directory. Only this CLI needs Node.js 22.2 or newer. `inspect` and `capture` also need Playwright and an installed Chrome or Chromium. An existing `playwright-cli` on `PATH` can supply its Playwright package. To override discovery, pass `--playwright` with an absolute path to a trusted module entry or `--browser` with an absolute path to a trusted browser executable. The tool installs nothing. Offline `compare` and `--help` need neither Playwright nor a browser. See `node "$SKILL_DIR/scripts/evidence.mjs" --help` for the schema and limits.

For example, save this plan as `evidence-plan.json` in your authorized working area. Use the actual fixture origin, route, and selectors supported by the project:

```json
{
  "version": 1,
  "origin": "http://127.0.0.1:4173",
  "cases": [{
    "id": "catalog-narrow-scrolled",
    "path": "/catalog",
    "viewport": {"width": 390, "height": 844},
    "ready": "#catalog",
    "observe": ["#products"],
    "scrollY": 400
  }]
}
```

```sh
node "$SKILL_DIR/scripts/evidence.mjs" inspect --plan evidence-plan.json
node "$SKILL_DIR/scripts/evidence.mjs" capture --plan evidence-plan.json --out evidence-before
# After the authorized change, capture again with the same case settings.
node "$SKILL_DIR/scripts/evidence.mjs" capture --plan evidence-plan.json --out evidence-after
node "$SKILL_DIR/scripts/evidence.mjs" compare --before evidence-before --after evidence-after
```

- Each case starts in a fresh headless Chromium context at device pixel ratio 1. Color scheme, reduced motion, forced colors, and screen/print emulate CSS media only. Neither these settings nor a narrow viewport test a device, touch, browser zoom, or assistive technology.
- Use simple single tag, class, or ID selectors. Limit `click`, `hover`, and `focus` to visible, actionable fixture targets explicitly authorized for that interaction. For a settled state, choose a `ready` selector that uniquely matches a visible element signaling that state after actions and scrolling. Neither a case label nor a visible match proves the intended state loaded.
- Animations still run. After readiness, `capture` measures immediately before and after taking the PNG. If measured geometry, media, or scroll changes, the case is unavailable and no PNG is saved. Matching measurements do not prove stable paint. Inspect continuous motion directly in an existing authorized browser.
- `inspect` returns measurements without artifacts. `capture` needs a new directory under an existing parent. It writes one viewport PNG per successful case, then `manifest.json` matching stdout. Name separate cases for explicit scroll positions and confirm actual scroll in the measurements. The tool does not stitch, retouch, or score captures.
- `compare` matches case IDs and requires compatible runtimes, case settings, observed environments, and actual CSS scroll. Confirm the fixtures correspond: origins and plan timeouts can differ. Review geometry and exact pixel differences alongside the images and coverage; they do not establish cause or quality.
- Read the versioned JSON on stdout even on nonzero exit. `ok` (0) means all cases were observed or compared. For `partial` (1), keep usable evidence and report each unavailable or non-comparable case. For `error` (2), report the command failure; do not use incomplete output as a bundle. Differences alone are not failures. Even on `ok`, check blocked requests, target statuses, and unsupported readings; unknown is not equality.

### Optional layout measurement

Prefer existing authorized browser tools for live or authenticated web sessions or when the CLI is unavailable. Use native inspection tools for native surfaces.

For exact geometry or scoped reflow, confirm the sanctioned preview's route, state, effective viewport and zoom or text settings. On the host, read `scripts/measure.js` from this trusted installed skill root as exact text into `source`. Send either whole expression through the existing browser tool's expression evaluator (`evaluate`):

```js
await evaluate(`(${source})()`); // Page only; no element scan
const selector = '#checkout';
await evaluate(`(${source})(${JSON.stringify(selector)})`); // Page and one target
```

Install nothing, inject no code into the product, and do not start or manage browser sessions for this. If unavailable, failed, or timed out, use authorized rendered inspection instead. Without a runtime, limit claims to source facts; leave geometry and reflow unmeasured.

- **Scope:** Omit the selector or supply one tag, class, or ID (1–128 characters total, matching `[.#]?[A-Za-z_][A-Za-z0-9_-]*` in full). Version 1 `status` is `invalid-input`, `unavailable` (with `reason`), or `observed`. Unsupported optional readings are `null`.
- **Target:** Even with an observed page, check `target.status` separately when requested: `observed`, `missing`, `ambiguous`, `no-box` (distinct from zero size), or `scan-limit`. The scan stops at a second match or 4,096 light-DOM elements in document order including the root. `scan-limit` means more remained; absence or uniqueness is unproven.
- **Interpretation:** Geometry uses current-runtime CSS pixels. Distinguish the layout viewport from `viewport.visual`. The transformed `rect` is viewport-relative. For the standards-mode root (`html`), client sizes describe the layout viewport and scroll sizes describe the document. Other elements report local metrics; an inline box can have zero client dimensions despite visible text. A local scroller may be intentional; zero `extraX` cannot rule out clipped text. Computed CSS font size does not prove text zoom. Inspect actual rendering, contrast, occlusion, hit areas, and behavior separately. Measurements inform judgment; they neither establish compliance nor change design authority.

## Assess design effectiveness

Assess the surface from the visitor's perspective: can they identify the subject, understand important information, find the next action, and complete the intended task? Determine whether hierarchy, sequence, density, type, imagery, color, and motion serve that path and fit the project. Look for a product-specific idea rather than an interchangeable template; preserve useful conventions and explicit user aesthetics.

Inspect:
- **Hierarchy:** primary content and action lead without making supporting information disappear.
- **Grouping:** related items read as groups; space distinguishes groups more clearly than gratuitous containers.
- **Typography:** real headings, body copy, metadata, and data roles remain legible and distinct at relevant widths.
- **Rhythm:** measure, line height, spacing, and density fit the actual content and usage scene.
- **Material:** imagery and proof depict the subject, rather than substituting decorative interface elements for missing substance.
- **Continuity:** repeated roles and adjacent states follow one coherent system, including supported themes.
- **Truth:** copy and demonstrations do not invent commercial claims, capability, or working integrations.

Preserve strengths. Explain observed friction and its consequence; do not penalize departures from your preferred aesthetic. Do not turn observations into arbitrary health scores or imply that a high total compensates for a blocked task.

## Exercise the primary path and states

- Use sanctioned fixtures, test accounts, or a local environment where required. Do not send real messages, spend money, delete records, or make irreversible submissions without authority.
- Exercise the affected path from entry to its task-specific outcome, not just a click or selected styling. When variant preview is part of the existing or requested behavior, its control must show the selected variant.

Check state transitions as well as static appearance:
- Initial, first-use, and empty states explain what is available and how to proceed.
- Loading preserves context, prevents accidental duplicate work where necessary, and communicates progress honestly.
- Errors identify the problem and recovery while retaining recoverable user input.
- Success confirms the actual result; an optimistic animation is not proof that persistence succeeded.
- Disabled or permission-limited controls communicate why the action is unavailable.
- Interrupted actions, cancellation, retries, and navigation do not strand the interface where these paths are relevant.

- Inspect realistic minimum, typical, and maximum content: long names/headings, localization expansion, missing images, many rows, zero values, and validation text as applicable.
- Do not invent states or build a speculative fault-injection framework beyond the changed flow's needs.
- Report states unreachable with available fixtures or authority.

## Keyboard and accessible operation

- On web and keyboard-capable native surfaces, traverse the changed flow without a pointer.
- Confirm logical focus order, visible focus, reachable controls, expected activation, and no keyboard traps.
- For overlays, inspect initial focus, contained navigation when appropriate, Escape or platform dismissal, and focus restoration to a meaningful element.
- After navigation, errors, or dynamic updates, verify understandable focus and status feedback; never focus removed or hidden content.
- Hover-only controls, pointer-only gestures, and color-only status are insufficient.

Inspect semantic structure or the native accessibility tree:
- Controls expose accurate names, roles, values, and changing states.
- Inputs have persistent labels; errors and help are programmatically associated when needed.
- Headings and landmarks describe the information hierarchy without abusing headings for styling.
- Meaningful images have useful alternatives; decorative imagery is excluded from the reading path.
- Status updates are announced appropriately without flooding or interrupting the user unnecessarily.
- Reading and focus order match the meaningful visual order.

- Prefer native semantic controls over recreating behavior with generic containers and ARIA.
- Where available and relevant, exercise a screen reader, including VoiceOver or TalkBack on native targets; tree inspection alone is not a screen-reader test.
- Do not claim comprehensive accessibility compliance from a scanner or one keyboard pass.

## Contrast, scaling, and input robustness

- Measure actual foreground/background combinations, including states, overlays, gradients, images, and every supported theme affected by the work.
- Over imagery or variable backgrounds, inspect legibility where the text actually lands. Visual inspection can flag a concern, but compressed screenshots and CSS fallback colors do not establish a numeric ratio. If the actual composited colors cannot be established, leave the ratio unmeasured.
- For WCAG AA web targets, normal text needs at least 4.5:1 and large text at least 3:1; large means at least 24 CSS pixels, or about 18.7 pixels when bold.
- Meaningful control boundaries, icons, and other required non-text indicators generally need at least 3:1 against adjacent colors. Apply the standard's actual exceptions; not every decorative border must qualify.
- Do not use placeholder text as the only label. Inactive-control exemptions do not justify unreadable essential explanations.
- Check focus and selection contrast; ensure sticky regions or overlays do not obscure focus.
- Convey errors, selection, and status with more than color.

- Inspect web text resized to 200% and reflow at narrow effective widths, such as a 320 CSS-pixel viewport or equivalent 400% zoom, where applicable.
- Keep essential controls and text available without clipping or unnecessary two-dimensional scrolling; genuinely two-dimensional data may need a contained scroll region.
- At actual browser zoom or text-size settings, check that meaningful labels and values remain complete and understandable, including digits, signs, units, and qualifiers. Exercise intended scroll regions with relevant input methods: reach their contents and continue scrolling the page. Confirm a user-facing problem before treating overflow as a defect; decorative bleed or intentional cropping is not the same as lost content.
- For native targets, inspect larger system text/accessibility sizes and relevant safe areas, keyboard insets, and orientations.
- Aim for comfortable targets, often around 44 CSS pixels on web. WCAG 2.2 AA's target-size criterion specifies 24 by 24 CSS pixels or qualifying spacing/exceptions, not a universal 44-pixel compliance rule.
- Respect platform targets such as 44 points on iOS and 48 dp on Android; inspect spacing and reachability in the actual usage context.

Exercise custom drag/slider/scroll controls with the relevant input method:
- The primary gesture completes rather than merely starting.
- Scrolling across the control does not accidentally activate it or trap page scroll.
- Interrupted gestures, cancellation, and lost capture leave usable state.
- A keyboard or other accessible alternative exists when the gesture alone excludes users.

## Motion and performance in context

- Check normal and reduced-motion settings. Preserve understandable state changes without forcing large movement, parallax, flashing, or motion-dependent content access.
- Keep essential content available without an entrance sequence completing; transitions must not interfere with focus or reading.
- Observe scroll, input responsiveness, loading, and layout stability in the affected flow.
- When performance is the task or observed jank needs explanation, profile the relevant path before choosing a fix.
- Do not claim speed from source inspection alone or add memoization, dependencies, or architecture without causal evidence.

## Correct and confirm the final state

- Prioritize blocked tasks, inaccessible controls, false information, data-loss risks, and broken layouts over ornamental defects.
- Fix causes, batch related corrections, then reinspect affected behavior and regression risks.
- Final evidence must cover current frontend files, assets, fonts, data, and dependencies. After later edits to any of these, refresh affected captures and measurements and re-exercise the affected path before handoff; unaffected checks need not restart.
- Continue until scoped requirements hold or a concrete unavailable prerequisite blocks them; a fixed pass count is not a completion criterion.
- Stop speculative visual tweaking once evidence supports the requested outcome.
- For read-only review, deliver prioritized findings, not fixes. Include location, evidence, user impact, a concrete remedy, and important strengths to preserve.

## Limits and handoff

- If the app cannot run or runtime inspection is prohibited, finish reachable source-level implementation or requested analysis.
- Record the exact missing dependency, access, fixture, device, or permission and remaining observations.
- Do not substitute a mock screen or stale capture for current behavior, or request information already available in project context.
- If an unavailable prerequisite prevents a named acceptance criterion, report that criterion as blocked; source completion is not runtime acceptance.
- Report changed or reviewed scope, meaningful observations, runtime/viewport/device provenance, corrections, and outstanding risks.
- Distinguish performed checks from recommendations and untested paths. Avoid “fully tested,” “all accessible,” or “ready to ship” unless evidence genuinely supports the claim's scope.
- Stop temporary inspection resources you created unless the assignment requires retaining them; preserve user-owned resources and artifacts.
