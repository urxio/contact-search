# Search Helper

Search Helper is a private, multi-congregation Next.js application for contact review and Team Progress territory tracking. Each congregation has isolated members, submissions, drafts, OTM files, ZIP codes, segments, feedback, and settings.

## Local development

```bash
npm install
npm run dev
npm test
npm run build
```

Copy the values documented in `.env.example` into `.env.local`. Use a `SESSION_SECRET` of at least 32 random characters.

### Feedback email

Bug reports and feedback submitted from **My settings → Help & feedback** are sent by the server to `borisnikaz@gmail.com`. Configure `RESEND_API_KEY` and `FEEDBACK_FROM_EMAIL` with a verified Resend sender address in every deployment environment. The reporter's email is used as the message Reply-To address.

## Multi-congregation rollout

The tenant-aware routes and APIs are gated by `MULTI_TENANT_ENABLED`.

1. Deploy with `MULTI_TENANT_ENABLED=false` and configure `DATABASE_URL`, `SESSION_SECRET`, and a one-time `PLATFORM_SETUP_TOKEN`.
2. Rehearse `npm run db:migrate` against a temporary Neon branch. For the automated isolation suite, set only `TEST_DATABASE_URL`; tests never fall back to `DATABASE_URL`.
3. Run the migration against production. It seeds all existing data into **Central French Alexandria** at `central-french-alexandria` and preserves the existing OTM file and Team Progress data.
4. Open `/setup` and create the first platform owner. Setup becomes unavailable after a platform owner exists.
5. Validate the Central workspace, then deploy with `MULTI_TENANT_ENABLED=true`.

Do not roll back to a pre-tenant release after a second congregation contains data. Roll back only to another tenant-aware release.

## Canonical routes

- `/auth/sign-in`, `/setup`, `/join/[token]`, `/auth/reset/[token]`
- `/workspaces`
- `/c/[slug]` and `/c/[slug]/team`
- `/c/[slug]/admin` and `/c/[slug]/settings`
- `/platform` and `/platform/dictionary`

Legacy pages and APIs remain available only while the feature flag is off. Once enabled, legacy global APIs return `404` to prevent accidental cross-congregation access.

## Admin automated screening

Only platform owners can use **Admin → Automated screening**; workspace administrators
do not see the tab, and its page and APIs return 404 for them. It can screen up to 10 ZIP packages (25,000 contacts per run) from Excel files uploaded
through ZIP coverage in the current workspace. Only unassigned packages and the
administrator's own assignments are eligible. Completed packages, submitted ZIP/page
ranges (including archived submissions and overlapping ranges), and packages assigned
to other users are excluded. Eligibility is checked in the picker and again when
creating, processing, resuming, and exporting a run. If a package becomes unavailable,
further research pauses; a call already in flight may finish. Saved results remain
visible for reference, but candidate exports exclude packages that are no longer
eligible. Members and workspace administrators cannot access
the page or its create, read, control, review, or download APIs.

The mode snapshots package rows, keeps dictionary surname matches, and optionally uses
the existing server-side `OPENROUTER_API_KEY` for Luna research of unique unmatched
surnames. Research uses GPT-6 Luna. The per-run model setting accepts only models listed in
`lib/screening-models.ts`, and a model is added only after a side-by-side check. Choose the target countries and a maximum number of new lookups; retries
count against that cap. A run pauses when its limit is reached. Research whose strongest
origin has two or more sources is reused for three years; empty or single-source results
expire after 60 days so they are researched again. Cached surname-only
evidence is shared across workspaces; package data and results remain scoped to the
congregation. Legacy prevalence-only cache results are not treated as origin evidence.

Runs execute as durable Vercel Workflows and persist their state in PostgreSQL. Use
Node.js 22.13 or later for local development. The Workflow adapter generates its own
internal routes during build/dev; these files and local workflow state are ignored by
Git. On Vercel, Workflow supplies its queue automatically. For local execution, use
`npm run dev`; no production research key is necessary for dictionary-only mode.

Results are **Keep**, **Review**, or **Low priority**, with source links and reversible
admin decisions. Candidate CSV downloads include Keep and Review in the usual contact
column order. Screening does not change original packages, active drafts, verification
flags, submissions, or territory completion. No numerical origin dataset is configured,
so origin percentages are not fabricated. A country association describes a surname,
not the contact's nationality or language.

Each run works in up to three parallel lanes, researching the surnames that affect the
most contacts first. A surname that another run is already researching is skipped until
its shared result is ready. Provider calls in flight across all runs and workspaces are
capped by `SCREENING_GLOBAL_CONCURRENCY` (default 3, allowed 1–10). Rate limits, timeouts,
network errors and provider 5xx responses are retried once after the provider's
`Retry-After` delay or a short backoff; a rate limit pauses new calls for every run until it
passes. Failed surnames stay in Review. Each run reports per-surname timings and counts of
dictionary matches, cache hits, researched, failed and retrying surnames. This cap
applies to automated screening; manual Luna lookups are separate.

Two automatic checks send doubtful research to Review instead of trusting it: **Only one
source** (research never lowers a contact to Low priority on fewer than two sources) and
**Mixed evidence** (a target country that is weaker than a non-target origin). Admins can mark
any researched result as wrong and set the correct country, or mark it unclear. The
correction applies to every contact with that surname in the run and to later screenings in
the same workspace, without changing anyone's row decisions. A platform owner's correction is
also saved as reviewed research for every workspace. Each correction is audited, and the
workspace's count of reported mistakes is shown with the results.

Platform owners see **Suggested from research** on the global dictionary page: surnames that
research (two or more sources) or an admin's correction tied to a target country, and that the
dictionary does not match yet. A platform owner's review or a correction outranks AI research.
Nothing is added automatically; each suggestion is added or dismissed by a platform owner, and
both are audited.

**Release for claiming** (below the results) hands screened packages to members. A platform
owner picks packages that nobody has opened yet and either leaves them open to claim or assigns
them to a member. Release freezes each row's final label (your Keep/Review choices included),
reason and up to two sources per country onto the package and makes it shared; later research or
corrections do not change it, and releasing again updates a package nobody has opened. The claim
list marks these packages **Screened** with their Keep/Review/Low priority counts. Opening one
gives the usual search page with Forebears, Luna and TruePeopleSearch, plus Keep, Review, Low
priority and All tabs (opening on Keep) that show how many rows in each still need a status, and
each row's label and reason. Members can see every tab, including Low priority. Labels are only a
surname clue; the member's status choice is what counts. Before release, and whenever a finished run is opened, its saved
research is re-checked with the current rules, so runs screened before a rule change are
corrected (your own row choices still win). Each row's short label names the target country its
decision rests on, or says the evidence is mixed or rests on one source. The results list has a
name search that covers the whole run, not only the page on screen. To refresh the labels of a
package that is already being worked on, unassign it and release it again: saved progress keeps
its statuses, notes and checks and only gets new labels. Releasing is refused while a run is
active, when a package is in progress or assigned elsewhere, or when its rows changed since the
screening.

Pause, resume and cancel are available. In-flight calls may finish after pause/cancel.
If a run stalls for five minutes, the admin can restart it from saved progress. Network
failures cannot guarantee exactly-once provider billing; each new dispatch consumes a
lookup allowance. Migrations are additive and run through the existing schema runner.

## Quick dictionary edits for platform owners

On the search page, platform owners get two extra choices in the selection bar. **Add to
dictionary** adds the selected people's whole surnames (for example "jean-baptiste", never its
parts) to the shared French dictionary. For Detected contacts, **Not French · remove from
dictionary** marks them as not French, as before, and also removes every dictionary entry that
matched their surnames, including a hyphenated part such as "louis" in "Saint-Louis". Both
changes apply to every workspace, are audited, and show the changed names with an **Undo** for
10 seconds. The list is then re-checked: rows that no longer match go back to Not checked, and
unchecked rows that now match become Detected. Workspace admins and members keep the original
Mark as Not French, which only records feedback. Labels in released screening packages are
frozen and do not change.

## Manual surname origin research

In a workspace, the globe button in the contact list or grid opens Forebears for a manual surname lookup. The separate Luna button opens a floating bottom panel aligned with the contacts table. GPT-6 Luna uses web search to suggest up to two likely historical or linguistic countries of origin for the surname, with links to the sources used. If the first search finds no supported origin, Luna works in three steps, and the panel says which one it is on (this dev branch checks Forebears first): (1) it fetches the surname's Forebears page and returns the countries in its "Most prevalent in" and "Highest density in" fields, labeled as where the name is common, not proven origin; (2) if Forebears lists none or cannot be read, a web search for the surname's origin; (3) if that also finds nothing, Forebears opens in a new tab for a manual check (if the browser blocks it, use the highlighted **Open Forebears** button). The contact list remains usable while the panel is open, and the result is a clue about the surname, not evidence of a contact's ancestry or nationality.

Set `OPENROUTER_API_KEY` on the server to enable research. The app sends only the surname to OpenRouter for GPT-6 Luna to research, never the contact's other details or the API key to the browser. Results and source links are cached by normalized surname across the whole platform, including inconclusive results; **Research again** refreshes that shared result. The Forebears button turns green when opened. The Luna button turns green after research completes, including when the origin is unclear; API errors leave it unchecked. The bottom panel retains an **Open Forebears** link for manual checking. Existing OnoGraph distribution data is kept separately and is never presented as origin research.

Platform owners can review Luna's inconclusive surnames in the **Origin unclear** tab next to **Dictionary**. The review list shows contacts whose lookups were recorded after this feature was added, with a Forebears link for each surname. Setting a country saves a manual result in the shared origin cache; it appears in the reviewed list for later correction and is protected from workspace refreshes. Older inconclusive cache entries remain reviewable by surname even when no contact details were recorded.
