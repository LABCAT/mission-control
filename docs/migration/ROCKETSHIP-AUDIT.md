# Launchpad components audit — what belongs in Rocketship

Task **PJ-123** (GitHub #180). Snapshot: `main` at merge of PR #175
(`4fb8ae4bf2901eb5058748dbb88d7c1cb587cc48`). Docs only: this ticket moves no
component code. The orchestrator creates the tasks listed under
[Proposed tasks](#proposed-tasks) from this file; nothing here writes to the
task board.

## How to read this audit

Scope, as briefed: every `.astro`/`.svelte` file on `main` in
`packages/launchpad`, `packages/rocketship-payload/src/astro` and `apps/vwok`.
That is **80 `.astro` files and 0 `.svelte` files** (there is no `.svelte`
file anywhere in this repo). Breakdown: 28 Launchpad components
(`packages/launchpad/src/components/`) + 4 Launchpad demo pages, 10
`rocketship-payload` renderers, and 38 files in `apps/vwok` (7 components,
1 layout, 30 pages). Every file is listed in the table below; demo pages and
vwok routes are included so the count reconciles, even though routes are
never component candidates.

Verdicts use one test, from `docs/migration/PLAN.md` principle 4 and
Rocketship's own placement rule (`.agents/rules/rocketship-component-placement.mdc`
in `LABCAT/rocketship`): a component belongs in Rocketship
(`packages/base`, `@labcat2020/rocketship`) only when it is reusable across
apps, has no app-specific business logic, and can expose a stable public
API. "Generic" here means: no job-board knowledge (no job, organisation,
application, alert, plan or checkout concepts) and no tenant knowledge (no
`SiteTenant`, tenant branding, locale/timezone/currency, tenant paths or vwok
constants), and reusable on any site with only props/slots changed.

| Verdict | Meaning |
|---|---|
| **Generic — move to Rocketship** | Passes the test today, or after the small API change named in the reason. Each one gets tasks under Proposed tasks. |
| **Generic — already in Rocketship** | No move needed: the file already is the generic Rocketship-side implementation (built on `@labcat2020/rocketship`, no tenant/domain knowledge) or an adapter into one. Listed for completeness; no proposed task, unless a follow-up is noted. |
| **Domain-specific — stays** | Job-board/tenant knowledge is the point of the component. PLAN.md already names this shape: "Only **job-board** compositions (JobCard, OrgCard, FilterBar, apply form) live in `launchpad`". The proposed Rocketship name column says where it stays for each one. |
| **Route/page — stays** | An Astro page or demo page: data loading, status codes and site wiring, not a reusable component. Kept in the table so nothing is silently unaudited. |

Two naming rules shape the "proposed Rocketship name and props API" column,
and the audit records the *intended* Rocketship API, not a copy of today's
Launchpad props:

1. **Rocketship names are unprefixed** (`Button`, `Card`, `PageNav` style),
   exported as `@labcat2020/rocketship/components/<Name>` from
   `packages/base`, with BEM classes under `.rs-`.
2. **Rocketship components never render words and consumers own content
   elements** (Rocketship decisions 5, 16, 17 in
   `_planning/component-review-decisions.md`): no `title`/`heading`/`label`
   text props for content the consumer writes, no heading-level props (the
   consumer picks the tag and classes it), props are options + `class` +
   the root element's native attributes spread onto the root. Where today's
   Launchpad component takes a label/heading prop, the table says what the
   Rocketship version should do instead (slot or consumer-written element).
   `label` as an *accessible name* for a landmark (`aria-label`) is the one
   surviving use, and the table calls it out where it applies.

The Svelte side matters for every proposed task: Rocketship ships Svelte
ports in `packages/svelte` (`@labcat2020/rocketship-svelte`), each ported
from a reviewed Astro original on `main` with identical `.rs-*` classes and
public props (`as` only where Astro has it). So each generic component below
gets one Rocketship task covering **Astro in `packages/base`, then the
Svelte port**, in that order — never Svelte-first from the Launchpad copy.

### What Rocketship 0.3.0 already has

`@labcat2020/rocketship@0.3.0` (`LABCAT/rocketship` `packages/base`) exports
24 components: `Alert`, `Button`, `Card`, `Checkbox`, `Container`, `Dialog`,
`Disclosure`, `Field`, `Fieldset`, `Figure`, `FileInput`, `Grid`, `Input`,
`Label`, `Popover`, `Radio`, `RangeInput`, `Scroll`, `Select`, `Stack`,
`Table`, `Textarea`, `Tooltip`, `Typography`, plus `styles` and `tokens/*`.
There is no `Pagination`, `Nav`, `Layout`/`BaseLayout`, `FilterBar`,
`Turnstile`, `Footer` or `SearchForm` — which is why the candidates below
are still Launchpad-local. `Pagination.astro` is the existing precedent:
its header marks it **TEMPORARY** ("Rocketship 0.3.0 has no Pagination
component… a generic component belongs in `LABCAT/rocketship` (an RCL task)
and launchpad then consumes it… delete this file and import the Rocketship
one… it only uses `--rs-*` tokens so the swap changes nothing visually").
Every PJ follow-up under Proposed tasks follows that pattern: the local
copy stays, marked TEMPORARY in its header, until the Rocketship release
lands. (That marking is part of the future swap tasks, not this docs-only
ticket — with the exception that `Pagination.astro` already carries it.)

## Audit table

Current props are summarised compactly; "—" in the Rocketship name column
means no Rocketship name is proposed. Paths are repo-relative.

### `packages/launchpad/src/components/` (28 files)

| Component | Path | Verdict | Reason | Proposed Rocketship name and props API |
|---|---|---|---|---|
| `Pagination` | `packages/launchpad/src/components/Pagination.astro` | **Generic — move to Rocketship** | Already TEMPORARY-marked for exactly this. Knows only page numbers and an `href` builder; no domain/tenant knowledge. Its model (`paginationModel` in `../tenant/pagination`) is pure. | **`Pagination`** `@labcat2020/rocketship/components/Pagination`. Props: `page: number`, `totalPages: number`, `href: (page: number) => string`, `label?: string` (landmark name, default `Pagination`), `previousLabel?`/`nextLabel?` — flag for Rocketship review: words-as-props conflicts with decision 16, so either keep these two as the documented exception (they are the control's own text, like Button text) or drop them and let consumers slot custom prev/next labels. Renders nothing when `totalPages <= 1`. |
| `SiteNav` | `packages/launchpad/src/components/SiteNav.astro` | **Generic — move to Rocketship** | A nav list with current-page marking. Takes `MenuLink[]` (`{href,label,newTab}`) from `../pages/menus`, but that shape is a plain link list any site has; normalisation/current logic is generic. No job/tenant knowledge. | **`Nav`** (flag the name: Rocketship review may prefer `SiteNav`/`Navigation`; `Nav` matches the short primitive style). Props: `label: string` (landmark name), `links: readonly { href: string; label: string; newTab?: boolean }[]`, `currentPath?: string`, `class?: string`. Export the link type as `NavLink` (or accept `AnchorHTMLAttributes`-style items). Keep: renders nothing for an empty list, external links get `rel="noopener"` + "(opens in a new tab)" text. |
| `FilterBar` | `packages/launchpad/src/components/FilterBar.astro` | **Generic — move to Rocketship** | PLAN.md names FilterBar as a launchpad composition, but the component itself is already data-driven: controls are described as data (`FilterControl`: search/text/select/checkbox), values are a query map, carried hidden fields come from `FilterDefinition[]`. Nothing in it knows jobs, categories or tenants — the job-board knowledge lives in `jobFilterControls()` in `../jobs/listing`, which stays. The "drop `page`" rule is the only listing-specific default; make it a prop. | **`FilterBar`**. Props: `action: string`, `controls: readonly FilterControl[]` (search the name at Rocketship review; export the type), `values?`, `definitions?` (hidden-field carry-over), `exclude?` (defaults to `['page']` — the swap task keeps today's default so vwok/demo behaviour is unchanged), `submitLabel?`/`clearLabel?`/`clearHref?` (same words exception question as Pagination), `class?`. Export `FilterControl`/`FilterDefinition`/`FilterValues` types alongside. |
| `Turnstile` | `packages/launchpad/src/components/Turnstile.astro` | **Generic — move to Rocketship** | A Cloudflare Turnstile form widget: site key + action/language/theme in, hidden `cf-turnstile-response` field + noscript/error text out. Used by apply, alert-signup, sign-in and employer sign-up forms on any site. The only coupling is `../tenant/turnstile` helpers (script URL, widget options, response field name, noscript wording) — pure functions/constants that move with it or are inlined as Rocketship defaults with props. | **`Turnstile`**. Props: `siteKey: string`, `action?`, `language?`, `theme?: 'auto' \| 'dark' \| 'light'`, `noscriptMessage?`, `id?`, `class?`, plus slot(s) for the error/noscript wording Rocketship prefers over props. Contract to preserve: renders the widget container + hidden response field, loads the Turnstile script once, fills the field on callback, shows the error line via callbacks (decision 16: default wording is the exception to flag, or slot it). No secret key ever. |
| `ConsentLine` | `packages/launchpad/src/components/ConsentLine.astro` | **Domain-specific — stays** | The markup is two links and a sentence, but the sentence is job-board legal copy per form kind (`alert`/`apply`/`signup`: "By sending this application…", "By subscribing…") from `../legal/links`, and the links default to the seeded `/privacy`/`/terms` pages. A generic Rocketship version would be an empty shell ("text + two links") with no reuse pull; the wording is Launchpad's. | — Stays in Launchpad. If a site ever needs the bare pattern, Rocketship's answer is `Typography` + links, not a new component. |
| `SiteFooter` | `packages/launchpad/src/components/SiteFooter.astro` | **Domain-specific — stays** | The reusable shell (Container, nav slot, copyright line) is thin, but the component's job is de-duplicating the seeded legal links against the footer menu (`legalFooterLinks`/`legalKindsInMenu` in `../legal/links`, `/privacy` + `/terms` defaults, tenant name). That policy is Launchpad's, not any site's. `BaseLayout` is its only caller. | — Stays in Launchpad. A future generic `Footer` would need a fresh API (consumer-written links + copyright slot); not proposed here — see "Considered and not proposed" below. |
| `BaseLayout` | `packages/launchpad/src/components/BaseLayout.astro` | **Domain-specific — stays** | A full document shell, but wired to `SiteTenant` (branding style attribute, locale, logo size), tenant SEO (`seoMeta`), the seeded-legal footer, `ViewAsBanner`, and the signed-in hint script. Extracting a generic `Layout` means inventing Rocketship's whole page-shell API (head slots, canonical, OG, JSON-LD escaping) — a design task, not a move. vwok's `SiteLayout` already shows the intended split: generic shell stays, site supplies tenant + head extras. | — Stays in Launchpad. Revisit only as a deliberate Rocketship `Layout` design (see "Considered and not proposed"). |
| `AlertNotice` | `packages/launchpad/src/components/AlertNotice.astro` | **Domain-specific — stays** | Renders Launchpad's `AlertNotice` type (`{kind,title,message}` from `../alerts/views`) into Rocketship `Alert` + `Typography`. The type and its copy-pickers (`subscribeNotice`, `confirmNotice`, …) are job-alert domain. Rocketship `Alert` already is the generic version; this is a domain adapter over it. | — Stays in Launchpad (adapter over Rocketship `Alert`, which already exists). |
| `AlertSignup` | `packages/launchpad/src/components/AlertSignup.astro` | **Domain-specific — stays** | "Get these jobs by email": hidden fields are the listing's filters (`alertFilterFields`), default action `/alerts/subscribe`, default heading names jobs. Job-alert domain end to end. | — Stays in Launchpad. |
| `AlertManageRequest` | `packages/launchpad/src/components/AlertManageRequest.astro` | **Domain-specific — stays** | "Email me a link to manage my alerts" form; default action `/alerts/manage`, anti-enumeration copy is alerts-domain. Uses generic `Turnstile` (above). | — Stays in Launchpad. |
| `AlertManageList` | `packages/launchpad/src/components/AlertManageList.astro` | **Domain-specific — stays** | One form per `AlertSummary` (frequency daily/weekly, active switch, save/delete actions). Pure job-alerts domain. | — Stays in Launchpad. |
| `ApplyForm` | `packages/launchpad/src/components/ApplyForm.astro` | **Domain-specific — stays** | The job application form (name/email/phone/message/CV/cover letter, `ApplyFieldError[]` from `../jobs/apply`). Field set and error model are the apply domain; PLAN.md names it as a launchpad composition. | — Stays in Launchpad. |
| `ApplyPage` | `packages/launchpad/src/components/ApplyPage.astro` | **Domain-specific — stays** | Whole `/jobs/{slug}/apply` page state (`closed`/`form`/`sent`, `jobPath`, tenant). Routing + apply domain. | — Stays in Launchpad. |
| `JobCard` | `packages/launchpad/src/components/JobCard.astro` | **Domain-specific — stays** | Island wrapper over `JobCardBody` (viewed pill + saved state scripts, `SAVED_JOBS_SAVE_PATH` default). Job domain; PLAN.md names it. | — Stays in Launchpad. |
| `JobCardBody` | `packages/launchpad/src/components/JobCardBody.astro` | **Domain-specific — stays** | Renders `JobSummary`: salary via tenant money formatting, closing date, featured/voluntary labels, save form. `headingLevel` also conflicts with Rocketship decision 5. Job domain. | — Stays in Launchpad. |
| `JobDetail` | `packages/launchpad/src/components/JobDetail.astro` | **Domain-specific — stays** | Body of `/jobs/{slug}` from `JobDetailView` + `SiteTenant`: facts, description, PDF, apply section, view beacon, similar jobs. Job domain. | — Stays in Launchpad. |
| `JobDetailPage` | `packages/launchpad/src/components/JobDetailPage.astro` | **Domain-specific — stays** | Whole job page: `JobPosting` JSON-LD, noindex rules for closed jobs, tenant resolution. Job + SEO domain. | — Stays in Launchpad. |
| `JobsListing` | `packages/launchpad/src/components/JobsListing.astro` | **Domain-specific — stays** | Listing body from `JobListingView`: job filters, cards, alert-summary wording, empty states. Composes generic pieces (FilterBar, Pagination — see their rows) but is itself the job-listing composition. | — Stays in Launchpad. |
| `JobsPage` | `packages/launchpad/src/components/JobsPage.astro` | **Domain-specific — stays** | Whole listing page: tenant chrome, listing JSON-LD, noindex-for-variants rule. Job + tenant domain. | — Stays in Launchpad. |
| `LatestJobs` | `packages/launchpad/src/components/LatestJobs.astro` | **Domain-specific — stays** | Section of `JobSummary[]` cards with RSS/all-jobs links. The only generic idea is "heading + card grid + empty state", which Rocketship `Grid`/`Stack`/`Card` already cover without a jobs-shaped wrapper. | — Stays in Launchpad. |
| `OrgCard` | `packages/launchpad/src/components/OrgCard.astro` | **Domain-specific — stays** | Renders `OrgSummary` (logo/initials, type/size/location facts, open-jobs count). Organisation domain; PLAN.md names it. | — Stays in Launchpad. |
| `OrganisationDirectory` | `packages/launchpad/src/components/OrganisationDirectory.astro` | **Domain-specific — stays** | Directory page body: organisation type/size filter options and `OrganisationDirectory` data from the CMS. Domain options (`ORGANISATION_TYPE_OPTIONS` etc.) are the knowledge. | — Stays in Launchpad. |
| `OrganisationProfile` | `packages/launchpad/src/components/OrganisationProfile.astro` | **Domain-specific — stays** | Organisation page body from `OrganisationProfile` data + its current jobs (`JobCardBody`). Domain. | — Stays in Launchpad. |
| `PageView` | `packages/launchpad/src/components/PageView.astro` | **Domain-specific — stays** | Whole CMS page: `PageView` segments, menus, tenant, latest-jobs/organisation-directory segment handling, page JSON-LD. It *consumes* the generic `RenderBlocks`; the page assembly is Launchpad's. | — Stays in Launchpad. |
| `SavedJobsList` | `packages/launchpad/src/components/SavedJobsList.astro` | **Domain-specific — stays** | The signed-in seeker's saved jobs (`SavedJobRow[]`, closed markers, remove posts). Account/job domain. | — Stays in Launchpad. |
| `JobViewTracker` | `packages/launchpad/src/components/JobViewTracker.astro` | **Domain-specific — stays** | One-job marker + idle script writing to Launchpad's browser-local viewed-jobs store (`../viewed-jobs`). The *pattern* (record an id when idle) is generic, but the store, the `data-job-id` contract with `JobCard`, and the "Viewed" pill are Launchpad features; a Rocketship version would export a storage contract no other consumer has. | — Stays in Launchpad. Revisit only if another consumer needs the same viewed-history contract. |
| `RecentlyViewed` | `packages/launchpad/src/components/RecentlyViewed.astro` | **Domain-specific — stays** | Reads Launchpad's viewed-jobs store and renders `{id,title,url}` entries (jobs-on-page or `?ids=` endpoint). Same contract as `JobViewTracker`; the generic list shell is `Stack`/`Typography`. | — Stays in Launchpad. |
| `ViewAsBanner` | `packages/launchpad/src/components/ViewAsBanner.astro` | **Domain-specific — stays** | "Viewing as another user" impersonation banner: `VIEW_AS_*` script/cookie contract and exit POST path from `../view-as`. Mission Control admin behaviour present on every page via `BaseLayout`. | — Stays in Launchpad. |

### `packages/rocketship-payload/src/astro/` (10 files)

This package is the already-generic sibling: Payload block configs +
zero-JS Astro renderers on Rocketship, no `payload-jobs` dependency, no
tenant values, plain block data in, no fetching (its README states this
contract). Every renderer takes `{ block }` (plus site-supplied `action`/
messages where noted) and validates hrefs. Verdict for all ten:
**Generic — already in Rocketship** in the sense that they *are* the generic
implementation today; the only follow-up is the scope rename the README
already plans (workspace name `@mission-control/rocketship-payload` moves
to the `@labcat2020` scope at publish time). They are Payload-shaped
(`blockType` data), so they belong with rocketship-payload / a future
`@labcat2020/rocketship-payload`, **not** in `packages/base` as primitives —
`packages/base` has no Payload dependency and these renderers do (Lexical,
media shapes). No `packages/base` move is proposed for any of them.

| Component | Path | Verdict | Reason | Proposed Rocketship name and props API |
|---|---|---|---|---|
| `banner` | `packages/rocketship-payload/src/astro/banner.astro` | **Generic — already in Rocketship** | Desktop/mobile `<picture>` banner from `BannerBlock`; aspect-ratio from image metadata, optional safe link. No domain/tenant knowledge. Used as the site-settings header banner. | Stays `banner` renderer in rocketship-payload: `{ block: BannerBlock }`. No base move. |
| `card-grid` | `packages/rocketship-payload/src/astro/card-grid.astro` | **Generic — already in Rocketship** | `CardGridBlock` (2–4 columns of image cards) over Rocketship `Card`/`Grid`. Generic content block. | Stays `card-grid` renderer: `{ block: CardGridBlock }`. No base move. |
| `cta` | `packages/rocketship-payload/src/astro/cta.astro` | **Generic — already in Rocketship** | `CtaBlock` (heading, body, links) over `Card`/`Button`. Generic. | Stays `cta` renderer: `{ block: CtaBlock }`. No base move. |
| `faq` | `packages/rocketship-payload/src/astro/faq.astro` | **Generic — already in Rocketship** | `FaqBlock` as native disclosures (`Disclosure`) with rich-text answers. Generic. | Stays `faq` renderer: `{ block: FaqBlock }`. No base move. |
| `feature-boxes` | `packages/rocketship-payload/src/astro/feature-boxes.astro` | **Generic — already in Rocketship** | `FeatureBoxesBlock` icon/title/body cards over `Card`/`Grid`. Generic. | Stays `feature-boxes` renderer: `{ block: FeatureBoxesBlock }`. No base move. |
| `form` | `packages/rocketship-payload/src/astro/form.astro` | **Generic — already in Rocketship** | Payload form-builder form as plain HTML; endpoint, Turnstile slot and wording are site-supplied, honeypot included. Generic by design. Note: vwok does **not** currently mount it in its `[...path]` component map (the CMS registers `formBlock`, but no vwok page renders `form` yet) — a wiring gap, not a genericity problem. | Stays `form` renderer: `{ block: FormBlock; action: string; status?: 'error' \| 'sent'; messages?... }`. No base move. Optional follow-up (not an RCL task): vwok mounts `form` in its map when the first form-builder page is needed. |
| `hero` | `packages/rocketship-payload/src/astro/hero.astro` | **Generic — already in Rocketship** | `HeroBlock` (eyebrow, heading, body, image, links) over `Container`/`Stack`/`Button`. Generic. | Stays `hero` renderer: `{ block: HeroBlock }`. No base move. |
| `map` | `packages/rocketship-payload/src/astro/map.astro` | **Generic — already in Rocketship** | Keyless lazy map embed from `MapBlock`; title/loading overridable by the site. Generic; also not yet in vwok's component map (CMS registers `mapBlock`). Same note as `form`. | Stays `map` renderer: `{ block: MapBlock; defaultTitle?: string; loading?: 'eager' \| 'lazy' }`. No base move. |
| `render-blocks` | `packages/rocketship-payload/src/astro/render-blocks.astro` | **Generic — already in Rocketship** | The block dispatcher: explicit component map, unknown types render nothing (warn in dev). Generic infrastructure; `PageView` and vwok's `[...path]` both consume it. | Stays `render-blocks`: `{ blocks?; components: BlockComponentMap; dev? }`. No base move. |
| `rich-text` | `packages/rocketship-payload/src/astro/rich-text.astro` | **Generic — already in Rocketship** | `RichTextBlock` via `lexicalToHtml`. Generic. | Stays `rich-text` renderer: `{ block: RichTextBlock }`. No base move. |

### `apps/vwok/src/components/` + `apps/vwok/src/layouts/` (8 files)

| Component | Path | Verdict | Reason | Proposed Rocketship name and props API |
|---|---|---|---|---|
| `JobSearchBlock` | `apps/vwok/src/components/JobSearchBlock.astro` | **Domain-specific — stays** | Tempting as a generic "search box", but its contract is job-board-shaped: GETs to the fixed `/jobs?q=` listing, label "Search jobs", id `job-search-q`, and it is the renderer for the `job-search` Payload block registered by `packages/payload-jobs` (`blocks/job-search.ts`: heading/placeholder/submitLabel only, "the form is a plain GET to `/jobs?q=`, drawn by the site"). A Rocketship `SearchForm` would need `action`/`name`/`id` props and still say nothing job-specific — possible, but the value is a three-field form Rocketship `Field`/`Input`/`Button` already compose in ten lines; the block belongs with the job-search block definition. | — Stays in vwok as the `job-search` block renderer (the Launchpad/Payload side owns the block). Not proposed for `packages/base`. |
| `AlertsView` | `apps/vwok/src/components/AlertsView.astro` | **Domain-specific — stays** | vwok-side view for every job-alert page: sets alert response headers/status, renders Launchpad alert components, `siteTenant` chrome. Site + alerts domain. | — Stays in `apps/vwok`. |
| `JobFormView` | `apps/vwok/src/components/JobFormView.astro` | **Domain-specific — stays** | The employer's job posting/editing form (`JobForm`, job types/categories/locations options, two-step flow). Job domain. | — Stays in `apps/vwok`. |
| `NotFoundPage` | `apps/vwok/src/components/NotFoundPage.astro` | **Domain-specific — stays** | A 404/410 page whose copy and parts are vwok/jobs-shaped: title "Page not found \| Vanuatu Wok", search form GETs `/jobs`, suggested links are `/`, `/jobs`, `/organisations`, chrome via `SiteLayout`/`siteTenant`. The generic skeleton (heading + lead + search + links) is advise-only: Rocketship `Container`/`Stack`/`Field` already compose it, and a base `NotFound` component would hard-code another site's routes. | — Stays in `apps/vwok`. If Rocketship ever wants an error-page pattern, it starts from the rules, not this file. |
| `JobsListingView` | `apps/vwok/src/components/JobsListingView.astro` | **Domain-specific — stays** | Thin vwok adapter: `siteTenant` + `BrandHead` into Launchpad `JobsPage` with `islands={false}`. Site wiring. | — Stays in `apps/vwok`. |
| `HomeShell` | `apps/vwok/src/components/HomeShell.astro` | **Domain-specific — stays** | Pre-CMS home shell with hard-coded vwok hero copy ("Find a job in Vanuatu") and `ogImagePath({kind:'home'})`. Site content. | — Stays in `apps/vwok`. |
| `BrandHead` | `apps/vwok/src/components/BrandHead.astro` | **Domain-specific — stays** | Three hard-coded vwok favicon `<link>`s (`/brand/icon-*.png`). Site brand asset; also the canonical example of something a generic head component must *not* bake in. | — Stays in `apps/vwok` (injected via `SiteLayout`/`JobsListingView` head slots). |
| `SiteLayout` | `apps/vwok/src/layouts/SiteLayout.astro` | **Domain-specific — stays** | vwok's layout: binds `siteTenant`, forwards `head`/`nav`/`footer-nav` slots into Launchpad `BaseLayout`. Site wiring over a Launchpad component that itself stays (see `BaseLayout` row). | — Stays in `apps/vwok/src/layouts/`. |

### Pages and demo pages (34 files: 30 vwok routes + 4 Launchpad demo routes)

Routes load data, set status/headers and wire site env/CMS clients; none is
a reusable component, so all are **Route/page — stays**. They are listed so
the 80-file scope reconciles exactly. The demo pages additionally serve as
the component gallery CI screenshots (`launchpad-smoke`), which is why they
compose Launchpad components by hand.

vwok routes — `apps/vwok/src/pages/[...path].astro` (CMS catch-all via
`PageView` + block map incl. `job-search`), `jobs/index.astro`,
`jobs/[slug].astro`, `jobs/[slug]/[category].astro`,
`jobs/[slug]/apply.astro`, `organisations/[slug].astro`,
`alerts/subscribe.astro`, `alerts/confirm/[token].astro`,
`alerts/manage/index.astro`, `alerts/manage/[token].astro`,
`alerts/unsubscribe/[token].astro`, `employer/sign-up/index.astro`,
`account/index.astro`, `account/accept-invite/index.astro`,
`account/join-request/index.astro`, `account/alerts/index.astro`,
`account/applications/index.astro`, `account/saved/index.astro`,
`account/profile/index.astro`, `account/sign-in-options/index.astro`,
`account/sign-in/index.astro`, `account/sign-in/code.astro`,
`account/sign-in/verify.astro`, `account/checkout/index.astro`,
`account/checkout/plan.astro`, `account/job-applications/index.astro`,
`account/jobs/new.astro`, `account/jobs/[id]/edit.astro`,
`account/organisation/index.astro`, `account/team/index.astro`.

Launchpad demo routes — `packages/launchpad/demo/src/pages/index.astro`
(hand-composed component gallery), `demo/src/pages/jobs/index.astro`,
`demo/src/pages/jobs/[slug].astro`, `demo/src/pages/jobs/[...path].astro`.

## Considered and not proposed

These came up while auditing and are recorded so the orchestrator does not
re-litigate them as RCL tasks:

- **Generic `Layout`/`BaseLayout` for `packages/base`.** The shell pattern
  (doctype, head, skip link, header/main/footer slots) is reusable, but the
  current component's API is `SiteTenant`-shaped and vwok already wraps it
  per site. Propose only as a from-scratch Rocketship design (slots for
  head/header/footer, branding as `--rs-*` style string, no tenant type),
  reviewed against the component rules — not as a move of this file.
- **Generic `Footer`.** Same reasoning: the copy/legal-dedup policy is
  Launchpad's. A base footer would be slots + copyright text prop only,
  which `Container` + `SiteNav` (once moved) already compose.
- **Generic viewed-history (`JobViewTracker` + `RecentlyViewed`).** The
  browser-local store contract is Launchpad's feature; Rocketship shipping
  it would freeze a storage format for one consumer.
- **`ConsentLine` as a generic privacy line.** The pattern (sentence with
  two links) is real, but every site's consent sentence differs by form
  purpose; Rocketship `Typography` + links is the generic answer.
- **`SearchForm` from `JobSearchBlock`.** See its row: fixed `/jobs?q=`
  contract belongs to the `job-search` Payload block in `payload-jobs`.
- **Moving rocketship-payload renderers into `packages/base`.** They are
  Payload-block-shaped and depend on Lexical/media helpers; `packages/base`
  must stay Payload-free. Their generic home is rocketship-payload itself
  (then the `@labcat2020` scope rename its README already plans).
- **Any `.svelte` work in this repo.** There are no `.svelte` files here;
  Svelte versions live in Rocketship's `packages/svelte` and are covered by
  the port step in each Rocketship task below.

## Proposed tasks

For the orchestrator: create one Rocketship task (RCL) and one PJ follow-up
per generic component below. Rocketship tasks are for repo
`LABCAT/rocketship`, project/board conventions there (founder reviews and
merges all Rocketship PRs); PJ follow-ups are for `LABCAT/mission-control`,
project **Payload Jobs**. "Released" below means a Rocketship release
containing the component (Astro export `@labcat2020/rocketship/components/<Name>`
and, for the port step, the matching Svelte export) is published and
consumable by an exact-version bump in this repo. Until then, each local
copy stays in place marked TEMPORARY in its file header, following the
`Pagination.astro` precedent verbatim: state that Rocketship has no such
component yet, that the local version exists only until that release, that
launchpad deletes the file and imports the Rocketship one when it lands,
and that it uses only `--rs-*` tokens so the swap changes nothing visually.
(The `Pagination` header already says this. For `Nav`, `FilterBar` and
`Turnstile`, add the same TEMPORARY header to the local copy when its
Rocketship task is created — comment-only, no behaviour change — so nobody
mistakes the local copy for the long-term home.)

Shared acceptance criteria for every Rocketship task (paste into each RCL
task; component-specific criteria follow):

- Astro first in `packages/base/src/components/<Name>.astro`, following
  Rocketship's component rules (`.agents/rules/rocketship-component-api.mdc`,
  BEM `.rs-*`, `--rs-*` tokens only, consumer owns content elements/words,
  props = options + `class` + native attributes spread on the root).
- Export added to `packages/base/package.json` (`./components/<Name>`) and
  the base README/index if applicable; Storybook story in `apps/astro`
  (default + variants/states that the props allow); axe-clean stories.
- Svelte port second, from the reviewed Astro original on `main` (never
  Svelte-first from the Launchpad copy): `packages/svelte/src/components/<Name>.svelte`
  with identical `.rs-*` classes and public props (`as` only where Astro
  has it), exports/index/README/tests updated, `svelte-check` passes,
  axe clean in light and dark. Record any API difference in the PR.
- No version bump in the component PRs themselves; the release is cut by
  Rocketship's normal publish flow. State the placement decision
  (Rocketship vs app) and why in the PR, per Rocketship's placement rule.
- Behaviour parity with the Launchpad original for every case listed in
  the component criteria (the Launchpad tests named there are the spec;
  port or mirror the cases, do not invent new behaviour).

Shared acceptance criteria for every PJ follow-up:

- Bump `@labcat2020/rocketship` to the exact released version (no
  `"latest"`/`"*"`), delete the local `.astro` copy (and its local-only
  helper/types if they moved wholesale; keep Launchpad helpers other
  components still import — each task says which), and repoint every
  internal importer to `@labcat2020/rocketship/components/<Name>`.
- Swap is behaviour-preserving: `pnpm typecheck && pnpm lint && pnpm test`
  and the affected builds (`pnpm --filter @mission-control/launchpad build`,
  `pnpm --filter @mission-control/vwok build` where vwok imports it) pass;
  Launchpad demo screenshot/smoke unchanged except where the Rocketship
  API intentionally differs (any visual diff is called out in the PR).
- If the Rocketship API dropped a Launchpad prop (e.g. a words prop under
  decision 16), the call sites write that content themselves in the same
  PR; no compat shim is kept in Launchpad.
- PR body carries the PJ slug, links the Rocketship (RCL) task/release, and
  states the migration situation (none — no schema change).

### 1. `Pagination` — generic

Source: `packages/launchpad/src/components/Pagination.astro` (already
TEMPORARY-marked) + pure model `paginationModel`/`resultsSummary` in
`packages/launchpad/src/tenant/pagination.ts`.

**Rocketship task (RCL): "Add `Pagination` component (Astro `packages/base`, then Svelte port)".**

- Scope: port the Launchpad component and its model to
  `packages/base/src/components/Pagination.astro`. Props per audit table
  (`page`, `totalPages`, `href(page)`, landmark `label`, prev/next labels
  subject to the decision-16 review note). Renders nothing when
  `totalPages <= 1`; disabled prev/next are `aria-disabled` spans; current
  page is a span with `aria-current="page"`; gaps render `…` with
  `aria-hidden`. Page-window logic (which pages/graph gaps show) moves with
  the component as an internal helper or a small exported type — decide in
  review whether `paginationModel` is exported or private.
- Also decide `resultsSummary` ("Showing X–Y of Z" text): it renders words,
  so by decision 16 it is **not** a Rocketship component; either leave it
  in Launchpad (recommended) or export it as a documented text helper.
  Record the decision in the PR.
- Acceptance: Astro component + story + tests covering: single page
  renders nothing; first/middle/last page prev/next states; gap collapsing
  for large ranges; `href` builder used for every link (page 1 href is
  call-site-chosen, e.g. bare listing URL); `--rs-*` tokens only (swap-in
  visual parity with the Launchpad copy). Then the Svelte port per the
  shared criteria, with the Svelte port checklist pasted into the PR.

**PJ follow-up: "PJ-… Swap Launchpad `Pagination` to Rocketship once released".**

- Scope: bump `@labcat2020/rocketship` to the release containing
  `Pagination`; delete `packages/launchpad/src/components/Pagination.astro`;
  repoint importers (`JobsListing`, demo `index.astro`, any test imports)
  to `@labcat2020/rocketship/components/Pagination`; keep or remove
  `../tenant/pagination` helpers per the Rocketship decision above (if
  `resultsSummary` stays, the module stays with only that export + tests).
- Acceptance: shared PJ criteria; existing pagination tests
  (`tenant/pagination.test.ts`, component tests referencing `Pagination`)
  pass against the Rocketship component or are removed only where the
  tested unit moved wholesale; demo pagination screenshot unchanged.

### 2. `SiteNav` → `Nav` — generic

Source: `packages/launchpad/src/components/SiteNav.astro`; link types in
`packages/launchpad/src/pages/menus.ts` (`MenuLink`, `MenuView` — only
`MenuLink` moves).

**Rocketship task (RCL): "Add `Nav` component (Astro `packages/base`, then Svelte port)".**

- Scope: `<nav>` list component per audit-table props. Current-page
  detection: compare normalised paths (strip query/hash, trim trailing
  slashes, root `/` special-case); external/absolute hrefs are never
  current. `newTab` links render `target="_blank" rel="noopener"` plus
  visually-available "(opens in a new tab)" text — decide in review whether
  that sentence is a prop, a slot, or Rocketship-rendered decoration under
  decision 16 (it is IA copy, so expect a prop with an English default or a
  consumer-written suffix element class).
- Acceptance: Astro component + story + tests covering: empty links render
  nothing; current marking incl. trailing-slash/query variants and root;
  external links never marked current; new-tab attributes; landmark label
  required. Then Svelte port per shared criteria (note: Svelte `as` only if
  Astro root needs it — `<nav>` is fixed here, so no `as` expected).

**PJ follow-up: "PJ-… Swap `SiteNav` to Rocketship `Nav` once released".**

- Scope: bump Rocketship; delete `SiteNav.astro`; repoint all importers
  (`BaseLayout` slots are consumer-side, `PageView`, vwok `AlertsView`,
  `NotFoundPage`, `organisations/[slug]`, demo) to the Rocketship import;
  `MenuLink` stays in Launchpad's `pages/menus` (Rocketship takes plain
  link objects) unless the RCL task exports an identical `NavLink` type and
  the swap adopts it — pick one, no duplicate types.
- Acceptance: shared PJ criteria; nav current-page behaviour verified in
  demo + vwok pages (primary/footer/top-bar instances); no markup-class
  regressions beyond the intended `.lp-nav` → `.rs-nav` rename (call out
  any SCSS referencing `.lp-nav`).

### 3. `FilterBar` — generic

Source: `packages/launchpad/src/components/FilterBar.astro`; helpers/types
in `packages/launchpad/src/tenant/filters.ts` (`FilterControl`,
`FilterDefinition`, `FilterValues`, `hiddenFilterFields`). Job-specific
control *construction* (`jobFilterControls` in `../jobs/listing`) stays.

**Rocketship task (RCL): "Add `FilterBar` component (Astro `packages/base`, then Svelte port)".**

- Scope: GET search/filter form per audit-table props. Controls render
  from data (search/text input, select with empty "any" option, checkbox
  that sends nothing when unticked — no JS). Hidden carry-over fields:
  values for definitions the bar has no control for are preserved, minus
  excluded names (`exclude` prop, default `['page']` to match Launchpad).
  Clear link is a ghost small Button to `clearHref`, only when provided.
  Submit/clear wording: same decision-16 review note as Pagination
  (expect either props-with-defaults as the documented exception or
  consumer-slotted labels; record the outcome).
- Acceptance: Astro component + story + tests covering: each control type
  (checked state, selected option, typed value); hidden-field carry-over
  and exclusion (incl. the default `page` exclusion); clear link omitted
  without `clearHref`; works with JS off (plain GET form, no client
  script); `--rs-*` tokens only. Export the control/definition types.
  Then Svelte port per shared criteria.

**PJ follow-up: "PJ-… Swap `FilterBar` to Rocketship once released".**

- Scope: bump Rocketship; delete `FilterBar.astro`; repoint importers
  (`JobsListing`, `OrganisationDirectory`, demo gallery) to
  `@labcat2020/rocketship/components/FilterBar`; move or keep
  `tenant/filters.ts` helpers per the RCL outcome (`jobFilterControls`
  and `parseFilters`/`hasActiveFilters` stay in Launchpad regardless —
  they are listing logic, not the bar).
- Acceptance: shared PJ criteria; filter behaviour unchanged (demo +
  vwok listings, organisation directory filters, carried-param case);
  `tenant/filters.test.ts` passes (trimmed only if a helper moved
  wholesale, with its cases mirrored in Rocketship).

### 4. `Turnstile` — generic

Source: `packages/launchpad/src/components/Turnstile.astro`; helpers in
`packages/launchpad/src/tenant/turnstile.ts` (`turnstileWidgetOptions`,
`turnstileScriptUrl`, `TURNSTILE_RESPONSE_FIELD`,
`TURNSTILE_NOSCRIPT_MESSAGE`, error codes). Server-side verification
helpers in the same module stay in Launchpad/the CMS — only the widget
rendering moves. Flag for Rocketship review: Turnstile is a
provider-specific widget (Cloudflare), unlike the provider-neutral
primitives; the placement test still passes (reusable, no app logic,
stable props API: site key in, response field out), but the RCL task
should record that decision explicitly, and keep the public site key the
only credential in props.

**Rocketship task (RCL): "Add `Turnstile` component (Astro `packages/base`, then Svelte port)".**

- Scope: widget container + hidden `cf-turnstile-response` input +
  noscript message + error line; client script renders every widget on the
  page (explicit rendering), loads the API script once, fills the hidden
  field on callback, clears it on error/expire callbacks and shows the
  error line. Props per audit table. Defaults: language `auto`, id derived
  from `action` (unique-id prop for pages with two forms). Wording
  (noscript/error): slot or props-with-defaults — record decision-16
  outcome in PR. Svelte port must handle the same lifecycle without
  double-rendering on remount (the current `data-rendered` guard is the
  spec).
- Acceptance: Astro component + story + tests covering: widget options
  serialisation (sitekey/action/language/theme/size as applicable);
  hidden field name/id wiring; multiple widgets per page render
  independently; noscript shown without JS; error line toggled by
  callbacks; script loaded at most once. Test with Cloudflare's Always
  Pass test key (`1x00000000000000000000AA`, already used in the demo) —
  no real keys in stories/tests. Then Svelte port per shared criteria
  (port checklist + API-difference notes; lifecycle differences recorded).

**PJ follow-up: "PJ-… Swap `Turnstile` to Rocketship once released".**

- Scope: bump Rocketship; delete `Turnstile.astro`; repoint importers
  (`ApplyForm`, `AlertSignup`, `AlertManageRequest`, vwok sign-in +
  employer sign-up pages) to `@labcat2020/rocketship/components/Turnstile`;
  trim `tenant/turnstile.ts` to the server-side verification helpers that
  stay (widget-option/URL helpers move only if Rocketship does not export
  equivalents; field-name constant must match exactly — it is a wire
  contract with the CMS verification code and the `form` block renderer).
- Acceptance: shared PJ criteria plus: every form that used the widget
  still posts `cf-turnstile-response`; demo gallery Turnstile example
  renders with the test key; no-JS submit path unchanged (server decides);
  `tenant/turnstile.test.ts` passes (trimmed only for helpers that moved).

### Explicitly no task

No RCL or PJ task is proposed for: the ten `rocketship-payload` renderers
(already generic; only the planned `@labcat2020`-scope rename, which is a
publish-time decision in that package's README, not a component task), the
Launchpad domain components, vwok components/layout/pages, and demo pages.
If the founder later wants a generic `Layout` or `Footer` in Rocketship,
open it as a fresh design task against the component rules — this audit
recommends against deriving its API from `BaseLayout`/`SiteFooter`.
