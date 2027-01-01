# Eleventy Publisher (Obsidian Plugin + CLI)

Publishes Markdown notes from an Obsidian vault into this Eleventy repository with frontmatter normalization, local attachment copying, Eleventy build verification, and separate `preview` and `publish` git flows.

## Install into Obsidian

Run from `cmd.exe`, passing the path to your Obsidian vault:

```cmd
tools\obsidian-plugin\install.cmd "C:\path\to\your\obsidian-vault"
```

Then in Obsidian:
1. Open **Settings -> Community plugins** and click **Reload plugins** (or restart Obsidian).
2. Enable **Eleventy Publisher**.
3. Open **Settings -> Eleventy Publisher** and set **Site repository path** to your local clone of this repository.
4. Copy `tools\obsidian-plugin\blog-post-template.md` into your vault's Templates folder if you want a starter note template.

## Usage in Obsidian

1. Open the Markdown post you want to preview or publish.
2. Click the **upload-cloud** ribbon icon or open the Command Palette and run **Eleventy Publisher: Preview or publish current note to robertmaxrees.com**.
3. Review or edit `Title`, `Description`, `Date`, `Tags`, `Slug`, and `Draft` in the modal:
   - **Dry Run**: Validates frontmatter, transforms Markdown, verifies all referenced images exist in `attachments/`, and prints the normalized frontmatter without touching git or repo files.
   - **Preview (Local Eleventy)**: Requires a clean repo on `master` (or the same post's `post/<slug>` branch). Checks out or creates `post/<slug>`, writes `posts/<slug>.md` and `img/posts/<slug>/*`, runs `npm run build`, commits, pushes `origin post/<slug>` (unless disabled in settings), stays on `post/<slug>`, and launches a Command Prompt running `npx @11ty/eleventy --watch --serve --port=8111` (`http://localhost:8111/posts/<slug>/`).
   - **Publish (Merge to master)**: Requires `Draft` unchecked and a clean repo on `master`. Updates `post/<slug>`, verifies `npm run build`, merges `--no-ff` into `master`, verifies `npm run build` on `master`, pushes `origin master` (triggering GitHub Actions deploy), deletes `post/<slug>`, and marks the Obsidian note with `draft: false`, `published: true`, and `published_url`.

## CLI Usage

```cmd
node scripts\publish-from-obsidian.mjs --file "C:\path\to\vault\Posts\my-post.md" --mode preview --dry-run
```

Useful flags:
- `--mode preview|publish` (default `preview`)
- `--vault <path>` (optional; auto-detected by walking up from `--file` to `.obsidian`)
- `--port <number>` (local Eleventy preview port; defaults to `8111`)
- `--dry-run` (validate and inspect without writing repo files or running git)
- `--no-push` (skip `git fetch`, `git pull`, and `git push`)
- `--no-launch` (in preview mode, skip opening a new Command Prompt with the Eleventy dev server)
- `--keep-branch` (keep `post/<slug>` after publishing)
- `--allow-draft` (override `draft: true` check in publish mode)
- `--slug <custom-slug>`
- `--json`

## Internal Anchors & Links

- **Heading links**: Use `[[#Section Heading|label]]` to link to any `h1` through `h6` heading on the same page (or `[[Other Post#Section Heading|label]]` for another published post). Heading slugs match Eleventy's built-in slugifier (including `&`, `+`, and duplicate headings).
- **Block IDs (non-heading anchors)**: Append `^my-anchor` to the end of a paragraph, list item, or blockquote (or place `^my-anchor` on its own line) and link to it with `[[#^my-anchor|label]]`. During publish, the trailing `^my-anchor` is stripped and replaced with an inline `<span id="my-anchor" class="block-anchor"></span>` at the start of the block.
- **Validation**: Dry-run and publish emit a warning if any same-page `#anchor` link does not match a heading, block ID, or raw HTML `id` in the post.

## Troubleshooting

- **Node not found when Obsidian runs the plugin**: Run `where node` in `cmd.exe` and paste the full path (for example `C:\Program Files\nodejs\node.exe`) into **Settings -> Eleventy Publisher -> Node.js executable**.
- **Dirty working tree / wrong branch**: The script fails fast whenever the repository has uncommitted changes or is not on `master` (or the target `post/<slug>` branch). Commit, stash, or switch to `master` before previewing or publishing.
