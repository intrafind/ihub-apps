# Appendix C: Open questions, silent assumptions and premortem

Status: draft for discussion · Date: 2026-12-13 · Part of [Theme packages](README.md)

## 1. Questions nobody has asked yet

Each question changes what we build. The owner is who should answer it.

| # | Question | Why it matters | Owner |
| --- | --- | --- | --- |
| Q1 | **Who is "the designer"?** IntraFind's design team, a partner, or the customer's agency? | Decides between a theme studio in iHub and a starter kit plus validator. Agencies work in Figma and never get an admin account in production. | PM |
| Q2 | **May a customer or partner remove "by IntraFind"?** The tagline, the footer line, the provenance record, the about page? | Decides whether white label is a licence entitlement. iHub has no licence gating today. | PM, legal, sales |
| Q3 | **Is the IntraFind look itself something a renamed product may use?** | Partners will start from it. Trade dress question. | Legal |
| Q4 | **Is dark mode mandatory for a theme**, or may a theme be light-only and force light? | Designers deliver light only. Derived dark may look muddy or fail contrast. | UI |
| Q5 | **What does "localization" mean?** Product names only, tone of voice, or new languages? | Only `en` and `de` ship. A new language needs a shipped base file. German articles and gender change with a name ("die Acme" vs "der iHub"). | PM |
| Q6 | **One theme per installation, or per group, tenant or subsidiary?** | Per group means per-request theme resolution and cache keys per theme. | PM, architecture |
| Q7 | **How does iFinder load a theme at runtime?** The format is now one suite format (D7). | iFinder themes are developer builds today; reading `products/ifinder/custom.css` and the tokens at runtime is new work in iFinder. | iFinder Apps team |
| Q8 | **Inside iFinder, who wins: the host's colours or the theme?** | Today the host bridge wins on colours and the theme on name and logo: a hybrid nobody chose. | UX |
| Q9 | **What happens to a theme when iHub adds or renames a token?** | V276 already moved installations to a new look. Themes need a contract version. | Architecture |
| Q10 | **Who may redistribute a corporate font?** | Most corporate font licences (for example BundesSans) are per installation. A marketplace theme must not carry them. | Legal |
| Q11 | **Who owns the accessibility statement (BFSG, BITV) when a customer brand fails contrast?** | The guard must win, and that must be agreed before the customer's designer delivers. | PM, customer |
| Q12 | **What about surfaces that need a redeploy?** Outlook manifest, extension store listing, Nextcloud `info.xml`. | The admin UI cannot change them live. An admin must download a new manifest or build. | Architecture |
| Q13 | **Does an Ansible-managed install conflict with a UI install?** | BRH owns `contents/` through Ansible; a UI change is overwritten on the next run. | Admin |
| Q14 | **What do app tiles, diagrams and document templates do on a rebrand?** | Each has its own colours today: app JSON, Mermaid default theme, template `brand.*`. A rebrand still shows indigo tiles. | UI |
| Q15 | **Is a theme confidential?** | A customer brand is often confidential before launch, but marketplaces and catalogs are public by default. | PM |
| Q16 | **How does support see what is behind a rebrand?** | A ticket with "AcmeAI" needs the iHub version and the active theme, visible to admins. With custom CSS, support also needs "switch the theme's CSS off" as the first step of any UI bug. | Support |
| Q17 | **Who reviews custom CSS in a marketplace theme?** | The marketplace shows it in full, but an admin cannot judge 2,000 lines of CSS. Does IntraFind review CSS before a theme enters an official or partner registry? | PM |
| Q18 | **Which parts get a `data-part` hook, and who keeps them stable?** | The hooks become a public styling API: renaming one breaks every theme that uses it. | Architecture, UI |

## 2. Assumptions the request makes silently

| Assumption | What we found | Consequence |
| --- | --- | --- |
| "A theme is one thing." | It is at least four things with four owners: the look (designer), the brand (marketing), the texts (localiser), the legal content (operator). | The package holds look and brand only; legal content never. |
| "Renaming is just strings." | 270 texts read the name from a key, but at least 12 surfaces hard-code it, and some need a new manifest or build. | Phase 1 fixes the surfaces and publishes a supported-surfaces table. |
| "The marketplace is reachable." | Most government installations are offline. | File import first; the marketplace is for private registries and offline bundles. |
| "Designers will use iHub's admin." | Designers work in Figma and hand over files. | DTCG token file and a validator are the authoring path; the admin editor is for adjusting. |
| "Colour is the brand." | A rebrand is mostly name, logo and font. The font is an allowlist, the logo slot is square, there is no dark logo. | Asset roles and font files are part of the plan, not polish. |
| "The IntraFind look is a stable base." | Tokens were added in December 2026 alone in four PRs. | Themes declare the contract version they use; missing roles fall back to the base. |
| "Admins switch themes often." | Most customers brand once and keep it. | Optimise for one careful import, rollback and safe updates, not a theme gallery. |
| "iFinder will follow." | APPS-1733 excluded logos and the browser title; iFinder themes are compiled. No iFinder ticket exists. | The format is a suite format (D7). Agree role names, product keys and the manifest with the iFinder Apps team before freezing v1. |
| "One stylesheet fits both products." | iHub and iFinder have different markup and class names. | Custom CSS is one file per product under `products/`; everything else is shared. |
| "A `.theme` file is ours." | Windows (desktop themes) and GTK already use `.theme`. | iHub recognises the file by content and also accepts `.zip`; the docs say not to open it in Windows. |
| "An imported theme is trusted like the admin." | Files from a marketplace or an agency are third-party content; SVGs are served as active content today. | Sanitising and safe serving are phase 1 work. |
| "Admins understand the layers." | Eight layers decide a colour with themes (look, theme tokens, admin, iFinder import, host, CSS variables, theme CSS, admin CSS). | The admin page shows where each value comes from. |

## 3. Premortem

It is December 2027. Themes shipped and are considered a failure. These are the most likely reasons, ranked by how likely and how damaging the panel judged them, with the earliest sign and what prevents it.

| # | What went wrong | Early warning sign | Prevention in this concept |
| --- | --- | --- | --- |
| 1 | **Half a rebrand.** The web UI says "Acme Copilot", but the Outlook ribbon, the extension list, the consent page, Word properties and the tab title before load still say "iHub". The partner's acceptance test fails; the customer calls it unfinished. | The bug list from the first partner demo. | Phase 1 makes the 12 surfaces read the brand; a supported-surfaces table in the docs; a CI check against new hard-coded product names. |
| 2 | **Nobody uses export or import.** Consultants keep editing `ui.json` and Ansible files, because the feature is UI-only and asset names are random. | The next GRS-type rebrand is done without it. | `contents/themes/<id>/` with fixed file names works as a file drop; PS is design partner; three pilot projects before general availability. |
| 3 | **Updates ate the tweaks, or nobody updates.** The marketplace's overwrite-and-detach rule was reused. Admins lost colours or detached everything. | Tickets "my colours are gone" after the first theme update; detach rate. | Themes are layers; the admin's values stay on top; the update dialog shows each conflict (D6). |
| 4 | **"My theme does not apply."** Old `cssVariables` or custom CSS masked it, or iHub ran inside iFinder and the host bridge won, and nothing explained why. | Support asks for screenshots of the theme page. | The page shows the source of each value; theme packages cannot set `cssVariables`; the "inside iFinder" rule is stated on the page. |
| 5 | **Themes look cheap.** Squashed wordmarks in square slots, a dark logo on the dark sidebar, a mismatched favicon, indigo app tiles and the wrong font. Every theme is "IntraFind in another colour". | Demo screenshots; designers asking for custom CSS. | Asset roles with light and dark logo, mark and wordmark slots; font files in phase 2; app tile and diagram palettes from the theme; sign-in page on the shared tokens. |
| 6 | **Themes break on upgrade.** A release adds tokens or changes markup; old themes look mixed, theme CSS targets classes that no longer exist; nobody knows which theme fits which version. | Tickets after the first minor release with screenshots of half-applied colours or broken layouts. | `products.ihub.compatibility` and `cssBuiltFor`; `data-part` hooks and the stability report; a one-click switch for the theme's CSS; sample themes rendered in walkthrough CI on every release; missing roles fall back to the base look, never to Classic. |
| 7 | **The guard silently fixed the brand.** Contrast fixes dropped colours without telling anyone; the theme never looked as designed; designers stopped trusting the system. | A designer asks "why is my green not used?". | No silent drops: a report card per pair with a suggested colour, blocking and warning tiers, the same report in CLI, import and editor. |
| 8 | **A theme became an attack path.** An SVG logo with a script ran on iHub's origin; theme CSS loaded a tracking pixel from a remote host or leaked attribute values through attribute selectors and `url()`. | A security review or a pentest finding. | SVG sanitising, sandbox headers for theme assets, zip limits, token validator; CSS parsed and rewritten, no remote `url()`, no `@import`, assets only from the package. |
| 9 | **Legal and commercial terms were never settled, and CSS hid the AI notice.** Sales could not answer "may we remove IntraFind?"; a theme's CSS covered the AI notice with another element. | Deals stalling on that question; a screenshot without the "AI-generated" marker. | Decision D3 in phase 0; the `ih-protected` layer plus the rendering check on import; licence notices and the about page as protected parts. |
| 11 | **Theme CSS became the new `customStyles`.** Every theme carried hundreds of fragile rules, support could not tell a theme bug from an iHub bug, and upgrades turned into CSS repair projects. | Stability reports with more fragile than stable rules; "switch CSS off" fixes most UI tickets. | `data-part` hooks for what brands change most; the stability report in import, export and marketplace; new tokens for the most common fragile rules, so the next theme needs no CSS for them. |
| 12 | **Admins double-clicked the file.** Windows tried to apply a `.theme` as a desktop theme and showed an error; admins thought the file was broken. | Support tickets "the theme file does not open". | Content-based detection, `.zip` accepted, a clear line in the import dialog and the docs. |
| 10 | **The marketplace stayed empty and iFinder never followed.** After two quarters only IntraFind's own themes are listed; customers still brand iFinder and iHub separately. | No iFinder ticket in 6.11 or 6.12; no third-party theme in the catalog. | Position the marketplace as distribution for private registries, not a store; agree the format with iFinder in phase 0 (D7). |

## 4. What we would do first to kill the riskiest assumptions

1. **Brand two real customers by hand with the proposed format** (a GRS-type co-brand and one partner rename) before writing code, and list every place the brand did not reach. This tests premortem items 1, 5 and 2.
2. **Ask legal and sales for D2 and D3** in one meeting with this concept, and show them the protected parts of the custom CSS. This tests item 9.
3. **Show the format to the iFinder Apps team** and agree the role names and manifest fields. This tests item 10.
4. **Give a designer the starter kit and the validator**, without help, and watch. This tests items 5 and 7.
5. **Export the custom CSS of three real customers** and run it through the stability report. If most rules are fragile, add `data-part` hooks and tokens for them before phase 1 ends. This tests items 6 and 11.
