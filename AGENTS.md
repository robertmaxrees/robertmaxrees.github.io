# AGENTS.md - Repository Reference

This document captures how `robertmaxrees.github.io` is structured, built, deployed, and styled so future sessions can jump straight in without rediscovering quirks.

## Overview & Deployment

- **Site**: Personal blog/site for Robert Max Rees II (`https://www.robertmaxrees.com/`, configured via `CNAME`).
- **Stack**: Static site built with Eleventy (`@11ty/eleventy` `^3.1.8`) using native ESM config (`eleventy.config.mjs`), Nunjucks (`.njk`), and Markdown (`.md`) templates, with zero CSS preprocessors or client bundlers.
- **Deployment**: GitHub Actions workflow `.github/workflows/eleventy_build.yml` triggers on push to `master`. It uses `actions/checkout@v7`, `actions/setup-node@v7` (`22.x`, matching `.nvmrc`), runs `npm ci` and `npm run build`, and deploys `_site/` to `gh-pages` via `peaceiris/actions-gh-pages@v4` using `GITHUB_TOKEN`.

## Branching Warning

- **`master` is the live production branch.**
- **`main` is an obsolete July 2022 starter template branch** (`firstpost` through `fourthpost`) that diverged early on.
- Always branch new work off `master`, not `main`.

## Commands

Defined in `package.json`:

- `npm run build` - `npx @11ty/eleventy` (outputs static HTML/assets to `_site/`)
- `npm run serve` - `npx @11ty/eleventy --serve --port=8111`
- `npm run start` - `npx @11ty/eleventy --watch --serve --port=8111`
- `npm run watch` - `npx @11ty/eleventy --watch`
- `npm run bench` - `DEBUG=Eleventy:Benchmark* npx @11ty/eleventy`
- `npm run debug` - `DEBUG=* npx @11ty/eleventy`

## Project Structure

- `eleventy.config.mjs` - ESM Eleventy 3 configuration, passthrough copies, plugins, filters, collections, and Markdown setup.
- `.eleventyignore` - Files and directories excluded from Eleventy processing (`README.md`, `AGENTS.md`, `scripts/`, `tools/`).
- `_data/metadata.json` - Global site metadata: `title`, `shortTitle`, `credentials`, `url`, `description`, `feed`, `jsonfeed`, `author`, `nav` items (trailing-slash normalized), and `config` flags (`showDateList`, `showDatePost`).
- `_includes/layouts/base.njk` - Root HTML shell: `<head>` metadata, OG/Twitter cards, favicons, Google Analytics (`gtag.js` `G-R3ZN0QECHW`), skip link, unified `.site-card` shell with integrated `.site-header` navigation (active state + `aria-current="page"`), `<main id="main-content">`, and `.site-footer`.
- `_includes/layouts/home.njk` - Wraps `base.njk` (`templateClass: tmpl-home`), renders the home `<h1>` (`shortTitle` + subtle `credentials`, no intro blurb) above `index.njk`.
- `_includes/layouts/page.njk` - Wraps `base.njk` (`templateClass: tmpl-page`), renders standard Markdown/HTML pages (`about`, `contact`, `404`, `page-list`) with consistent `.page-header` and `.prose-body`.
- `_includes/layouts/post.njk` - Wraps `base.njk` (`templateClass: tmpl-post`), renders post title, readable mono date + pill tags, `.prose-body`, and responsive prev/next `.post-pager`.
- `_includes/postslist.njk` - Reusable partial rendering `postslist | reverse` in two variants: `"featured"` (full-width rows with title, readable date, description, and tag pills on Home) and default `"compact"` (responsive CSS Grid date + title + tags on Archive/Tags).
- `index.njk` - Home page showing up to 3 most recent posts (`postslistVariant = "featured"`) and archive link.
- `archive.njk` - Full posts list at `/posts/` (`permalink: /posts/`) using compact rows.
- `search.njk` & `js/search.js` - Client-side search page (`/search/`) fetching `/feed/feed.json`, matching across title, summary, tags, and stripped body text, supporting `?q=` query params, and normalizing absolute URLs to relative paths.
- `tags-list.njk` (`/tags/`) & `tags.njk` (`/tags/{{ tag | slugify }}/`) - Tag index with post counts and per-tag post archives.
- `page-list.njk` - Paginated responsive table of all `collections.all` URLs at `/page-list/`.
- `about/index.md`, `contact/index.md`, `404.md` - Static content pages using `layouts/page.njk`.
- `posts/` - Markdown blog posts; `posts/posts.json` sets default `layout: layouts/post.njk` and tags every file in `posts/` with `"posts"`.
- `scripts/publish-from-obsidian.mjs` & `tools/obsidian-plugin/` - Obsidian-to-blog publishing script and plugin tooling (excluded from Eleventy build).
- `feed/feed.njk`, `feed/json.njk`, `feed/htaccess.njk`, `sitemap.xml.njk` - Atom feed (`/feed/feed.xml`) and JSON Feed 1.1 (`/feed/feed.json`, including `summary` and `tags`) using `getNewestCollectionItemDate` and `dateToRfc3339`, plus XML sitemap (`/sitemap.xml`).
- `css/styles.css` - Single CSS-variable-driven responsive stylesheet controlling the entire layout and theme.
- `img/favicon/` - Favicon and touch icons.
- `webmetricsdemo/index.html` - Standalone minimal HTML page (not using Eleventy templates).
- `shelterinplaceradio.txt` - Static text file in repo root.

## Eleventy Config & Helpers (`eleventy.config.mjs`)

- **Passthrough copies**: `img`, `css`, `js`, `CNAME`.
- **Plugins**: `@11ty/eleventy-plugin-rss` (`^3.1.0`), `@11ty/eleventy-plugin-syntaxhighlight` (`^5.0.2`, with `tabindex: 0` on `<pre>`), `@11ty/eleventy-navigation` (`^1.0.5`).
- **Filters**: `readableDate` (`dd LLL yyyy` UTC), `htmlDateString` (`yyyy-LL-dd` UTC), `head` (array slice from start or end), `min`, `filterTagList` (strips `all`, `nav`, `post`, `posts`).
- **Collections**: `tagList` builds an alphabetically sorted unique list of user-facing tags across all items.
- **Markdown**: `markdown-it` (`html: true`, `linkify: true`) + `markdown-it-anchor` (`#` permalink after `h2`-`h4`, revealed on hover/focus).
- **Template engines**: `md`, `njk`, `html`, `liquid` (`markdownTemplateEngine: "njk"`, `htmlTemplateEngine: "njk"`).

## Design System (`css/styles.css`)

- **Shell & Palette**: `#333333` outer charcoal canvas; unified `.site-card` inside `.site-shell` (`max-width: 1240px`), `#f9f9f9` background, `1px solid #afafaf` border, `14px` radius with integrated `#f0f1f3` header band; `#268bd2` primary accent/links/active nav pill; `#e9eef4` soft pill tags; `#eef3f8` high-contrast blockquotes with `4px solid #268bd2` left border; `#44475a` Dracula code blocks with full Prism token palette.
- **Typography**: System sans stack (`system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`) across UI, headings, tags, and prose; subtle tabular monospace (`ui-monospace, "Cascadia Code", "Source Code Pro", Menlo, Consolas, monospace`) reserved strictly for `<time>` dates and `code`/`pre`.
- **Responsiveness**: Content spans the full inner card width (`padding: clamp(1.25rem, 4vw, 2.25rem)`), wrapping header/nav at `<= 680px`, stacking compact archive rows at `<= 680px`, and stacking featured post dates, post pager links, and footer items at `<= 560px`.

## Working Conventions

- **JavaScript**: Always use curly brackets `{}` for `if`/`else`, `for`, and `while` statements, even single-line bodies.
- **Shell commands (Windows)**: Prefer `cmd` syntax over PowerShell when practical.
- **Git operations**: Always use standard `git` CLI commands; never read/edit/delete inside `.git` directly.
