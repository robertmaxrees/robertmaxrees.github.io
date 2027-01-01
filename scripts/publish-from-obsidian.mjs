#!/usr/bin/env node

import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

let sindreSlugify = null;
try {
  const slugifyMod = await import("@sindresorhus/slugify");
  sindreSlugify = slugifyMod.default || null;
} catch {
  sindreSlugify = null;
}

const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".avif"
]);

const STRIPPED_FRONTMATTER_KEYS = new Set([
  "status",
  "draft",
  "slug",
  "cssclasses",
  "cssclass",
  "aliases",
  "alias",
  "publish",
  "published",
  "published_url",
  "created",
  "updated"
]);

const REPO_GITHUB_BASE = "https://github.com/robertmaxrees/robertmaxrees.github.io";
const SITE_BASE_URL = "https://www.robertmaxrees.com";
const DEFAULT_PREVIEW_PORT = 8111;
const DEFAULT_BLOG_POSTS_DIR_NAME = "Blog Post Ideas";

/**
 * Format today's local date as YYYY-MM-DD.
 * @returns {string}
 */
function getTodayLocalDate() {
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Validate and normalize a YYYY-MM-DD date string (or ISO datetime prefix).
 * @param {unknown} rawDate
 * @returns {string}
 */
function normalizeDate(rawDate) {
  if (rawDate === undefined || rawDate === null || String(rawDate).trim() === "") {
    return getTodayLocalDate();
  }

  const text = String(rawDate).trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (!match) {
    throw new Error(`Invalid date "${text}". Expected YYYY-MM-DD.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date "${text}".`);
  }

  return `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * Generate a URL-safe slug from a title or custom slug value.
 * @param {string} input
 * @returns {string}
 */
function slugify(input) {
  return String(input)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['"\u2018\u2019\u201c\u201d]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Strip inline Markdown formatting from a heading string to match markdown-it-anchor token text.
 * @param {string} input
 * @returns {string}
 */
function stripMarkdownForHeading(input) {
  let text = String(input);
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
  text = text.replace(/\[\[([^\]]+)\]\]/g, "$1");
  text = text.replace(/`([^`]*)`/g, "$1");
  text = text.replace(/(\*\*|__)(.*?)\1/g, "$2");
  text = text.replace(/(\*|_)(.*?)\1/g, "$2");
  text = text.replace(/~~(.*?)~~/g, "$1");
  text = text.replace(/<[^>]+>/g, "");
  return text.trim();
}

/**
 * Generate a heading anchor slug aligned with Eleventy's built-in slugify filter.
 * @param {string} input
 * @returns {string}
 */
function slugifyHeading(input) {
  const cleaned = stripMarkdownForHeading(input);
  if (sindreSlugify !== null) {
    return sindreSlugify(cleaned, { decamelize: false });
  }
  return slugify(cleaned);
}

/**
 * Convert an Obsidian heading or block-ID reference into a URL fragment.
 * @param {string} headingPart
 * @returns {string}
 */
function formatAnchorFragment(headingPart) {
  const trimmed = String(headingPart).trim();
  if (trimmed === "") {
    return "";
  }
  if (trimmed.startsWith("^")) {
    const blockId = trimmed.slice(1).trim();
    return /^[A-Za-z0-9-]+$/.test(blockId) ? blockId : "";
  }
  return slugifyHeading(trimmed);
}

/**
 * Record a warning once.
 * @param {string[]} warnings
 * @param {Set<string>} seenWarnings
 * @param {string} message
 */
function pushUniqueWarning(warnings, seenWarnings, message) {
  if (!seenWarnings.has(message)) {
    seenWarnings.add(message);
    warnings.push(message);
  }
}

/**
 * Convert Obsidian block IDs (^anchor-id) into inline HTML anchor spans at the start of the block.
 * @param {string} text
 * @param {Set<string>} definedBlockIds
 * @param {string[]} warnings
 * @param {Set<string>} seenWarnings
 * @returns {string}
 */
function transformBlockIds(text, definedBlockIds, warnings, seenWarnings) {
  const lines = text.split("\n");
  const outputLines = [];

  for (const line of lines) {
    const standaloneMatch = line.match(/^(\s*)\^([A-Za-z0-9-]+)\s*$/);
    if (standaloneMatch) {
      const indent = standaloneMatch[1];
      const blockId = standaloneMatch[2];
      if (definedBlockIds.has(blockId)) {
        pushUniqueWarning(
          warnings,
          seenWarnings,
          `Duplicate block ID "^${blockId}" found in this post.`
        );
      } else {
        definedBlockIds.add(blockId);
      }
      outputLines.push(`${indent}<span id="${blockId}" class="block-anchor"></span>`);
      continue;
    }

    const trailingMatch = line.match(/^(.+?)[ \t]+\^([A-Za-z0-9-]+)[ \t]*$/);
    if (trailingMatch && !trailingMatch[1].endsWith("[")) {
      const strippedLine = trailingMatch[1];
      const blockId = trailingMatch[2];
      if (definedBlockIds.has(blockId)) {
        pushUniqueWarning(
          warnings,
          seenWarnings,
          `Duplicate block ID "^${blockId}" found in this post.`
        );
      } else {
        definedBlockIds.add(blockId);
      }

      const spanTag = `<span id="${blockId}" class="block-anchor"></span>`;
      const headingPrefix = strippedLine.match(/^(\s{0,3}#{1,6}\s+)/);
      if (headingPrefix) {
        outputLines.push(
          `${headingPrefix[1]}${spanTag}${strippedLine.slice(headingPrefix[1].length)}`
        );
        continue;
      }

      const quotePrefix = strippedLine.match(/^(\s*(?:>\s*)+)/);
      if (quotePrefix) {
        const rest = strippedLine.slice(quotePrefix[1].length);
        const nestedListPrefix = rest.match(/^((?:[-*+]|\d+[.)])\s+)/);
        if (nestedListPrefix) {
          outputLines.push(
            `${quotePrefix[1]}${nestedListPrefix[1]}${spanTag}${rest.slice(nestedListPrefix[1].length)}`
          );
        } else {
          outputLines.push(`${quotePrefix[1]}${spanTag}${rest}`);
        }
        continue;
      }

      const listPrefix = strippedLine.match(/^(\s*(?:[-*+]|\d+[.)])\s+)/);
      if (listPrefix) {
        outputLines.push(
          `${listPrefix[1]}${spanTag}${strippedLine.slice(listPrefix[1].length)}`
        );
        continue;
      }

      outputLines.push(`${spanTag}${strippedLine}`);
      continue;
    }

    outputLines.push(line);
  }

  return outputLines.join("\n");
}

/**
 * Strip inline code spans from a Markdown text segment so code examples aren't scanned as links/IDs.
 * @param {string} text
 * @returns {string}
 */
function stripInlineCode(text) {
  return text.replace(/`[^`\n]*`/g, "");
}

/**
 * Collect defined anchors (block IDs, ATX heading slugs with deduplication, and raw HTML IDs)
 * and warn about any broken same-page #anchor links.
 * @param {Array<{ type: string, content: string }>} segments
 * @param {Set<string>} definedBlockIds
 * @param {string[]} warnings
 * @param {Set<string>} seenWarnings
 */
function validateSamePageAnchors(segments, definedBlockIds, warnings, seenWarnings) {
  const definedAnchors = new Set(definedBlockIds);
  const usedHeadingSlugs = new Set();

  for (const segment of segments) {
    if (segment.type !== "text") {
      continue;
    }

    const lines = segment.content.split("\n");
    for (const line of lines) {
      const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (headingMatch) {
        const baseSlug = slugifyHeading(headingMatch[2]);
        if (baseSlug !== "") {
          let finalSlug = baseSlug;
          if (usedHeadingSlugs.has(finalSlug)) {
            let counter = 1;
            while (usedHeadingSlugs.has(`${baseSlug}-${counter}`)) {
              counter += 1;
            }
            finalSlug = `${baseSlug}-${counter}`;
          }
          usedHeadingSlugs.add(finalSlug);
          definedAnchors.add(finalSlug);
        }
      }
    }

    const withoutInlineCode = stripInlineCode(segment.content);
    const idAttrRegex = /\bid=["']([^"']+)["']/gi;
    let idMatch;
    while ((idMatch = idAttrRegex.exec(withoutInlineCode)) !== null) {
      if (idMatch[1] !== "") {
        definedAnchors.add(idMatch[1]);
      }
    }
  }

  for (const segment of segments) {
    if (segment.type !== "text") {
      continue;
    }

    const withoutInlineCode = stripInlineCode(segment.content);
    const linkPatterns = [
      /\[[^\]]*\]\(#([^)\s]+)\)/g,
      /<a\b[^>]*\bhref=["']#([^"'\s]+)["']/gi
    ];

    for (const pattern of linkPatterns) {
      let linkMatch;
      while ((linkMatch = pattern.exec(withoutInlineCode)) !== null) {
        const rawFragment = linkMatch[1];
        if (/^fn(?:ref)?\d/i.test(rawFragment)) {
          continue;
        }
        let decodedFragment = rawFragment;
        try {
          decodedFragment = decodeURIComponent(rawFragment);
        } catch {
          decodedFragment = rawFragment;
        }
        if (!definedAnchors.has(rawFragment) && !definedAnchors.has(decodedFragment)) {
          pushUniqueWarning(
            warnings,
            seenWarnings,
            `Broken internal anchor link "#${rawFragment}": no matching heading or block ID found in this post.`
          );
        }
      }
    }
  }
}

/**
 * Sanitize an attachment filename for web URLs.
 * @param {string} filename
 * @returns {string}
 */
function sanitizeAssetFilename(filename) {
  const ext = path.extname(filename);
  const base = path.basename(filename, ext);
  const cleanBase = base
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  const finalBase = cleanBase.length > 0 ? cleanBase : "image";
  return `${finalBase}${ext.toLowerCase()}`;
}

/**
 * Unquote a single YAML scalar string.
 * @param {string} value
 * @returns {string}
 */
function unquoteYamlString(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Parse a simple YAML scalar value into JS primitive.
 * @param {string} raw
 * @returns {unknown}
 */
function parseYamlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "null" || trimmed === "~") {
    return "";
  }
  if (trimmed === "true") {
    return true;
  }
  if (trimmed === "false") {
    return false;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner === "") {
      return [];
    }
    const items = [];
    let current = "";
    let quoteChar = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quoteChar !== null) {
        current += ch;
        if (ch === quoteChar && inner[i - 1] !== "\\") {
          quoteChar = null;
        }
      } else if (ch === '"' || ch === "'") {
        quoteChar = ch;
        current += ch;
      } else if (ch === ",") {
        const cleaned = unquoteYamlString(current);
        if (cleaned !== "") {
          items.push(cleaned);
        }
        current = "";
      } else {
        current += ch;
      }
    }
    const tail = unquoteYamlString(current);
    if (tail !== "") {
      items.push(tail);
    }
    return items;
  }
  return unquoteYamlString(trimmed);
}

/**
 * Split a Markdown document into frontmatter text, parsed object, body, and line ending.
 * @param {string} rawContent
 * @returns {{ hasFrontmatter: boolean, frontmatterLines: string[], data: Record<string, unknown>, body: string, eol: string }}
 */
function parseMarkdownDocument(rawContent) {
  const eol = rawContent.includes("\r\n") ? "\r\n" : "\n";
  const withoutBom = rawContent.startsWith("\uFEFF") ? rawContent.slice(1) : rawContent;
  const lines = withoutBom.split(/\r?\n/);

  if (lines.length === 0 || lines[0].trim() !== "---") {
    return {
      hasFrontmatter: false,
      frontmatterLines: [],
      data: {},
      body: withoutBom,
      eol
    };
  }

  let endIndex = -1;
  for (let i = 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "---" || trimmed === "...") {
      endIndex = i;
      break;
    }
  }

  if (endIndex === -1) {
    throw new Error("Frontmatter opening '---' has no matching closing '---'.");
  }

  const frontmatterLines = lines.slice(1, endIndex);
  const body = lines.slice(endIndex + 1).join(eol);
  const data = {};

  let currentArrayKey = null;
  for (let i = 0; i < frontmatterLines.length; i++) {
    const line = frontmatterLines[i];
    if (line.trim() === "" || line.trim().startsWith("#")) {
      continue;
    }

    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentArrayKey !== null) {
      if (!Array.isArray(data[currentArrayKey])) {
        data[currentArrayKey] = [];
      }
      const itemVal = unquoteYamlString(listMatch[1]);
      if (itemVal !== "") {
        data[currentArrayKey].push(itemVal);
      }
      continue;
    }

    const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (keyMatch) {
      const key = keyMatch[1];
      const rawVal = keyMatch[2];
      if (rawVal.trim() === "") {
        data[key] = [];
        currentArrayKey = key;
      } else {
        data[key] = parseYamlScalar(rawVal);
        currentArrayKey = Array.isArray(data[key]) ? key : null;
      }
    } else {
      currentArrayKey = null;
    }
  }

  return {
    hasFrontmatter: true,
    frontmatterLines,
    data,
    body,
    eol
  };
}

/**
 * Quote a YAML scalar string safely when needed.
 * @param {string} value
 * @returns {string}
 */
function formatYamlString(value) {
  const str = String(value);
  if (str === "") {
    return '""';
  }

  const needsQuotes =
    /^[\s\-?:,\[\]{}#&*!|>'"%@`]|[\s]$|:\s|\s#|\n|\r/.test(str) ||
    /^(true|false|null|yes|no|on|off|~)$/i.test(str) ||
    /^-?\d+(?:\.\d+)?$/.test(str);

  if (needsQuotes) {
    return JSON.stringify(str);
  }
  return str;
}

/**
 * Normalize frontmatter tags into a deduplicated string array.
 * @param {unknown} rawTags
 * @returns {string[]}
 */
function normalizeTags(rawTags) {
  let rawList = [];
  if (Array.isArray(rawTags)) {
    rawList = rawTags;
  } else if (typeof rawTags === "string" && rawTags.trim() !== "") {
    rawList = rawTags.split(",");
  }

  const seen = new Set();
  const result = [];
  for (const entry of rawList) {
    const cleaned = String(entry).trim().replace(/^#+/, "");
    if (cleaned === "") {
      continue;
    }
    const lower = cleaned.toLowerCase();
    if (lower === "posts" || seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    result.push(cleaned);
  }

  if (result.length === 0) {
    return ["general"];
  }
  return result;
}

/**
 * Serialize validated Eleventy post frontmatter.
 * @param {Record<string, unknown>} data
 * @param {string} title
 * @param {string} description
 * @param {string} date
 * @param {string[]} tags
 * @returns {string}
 */
function serializePostFrontmatter(data, title, description, date, tags) {
  const lines = [
    "---",
    `title: ${formatYamlString(title)}`,
    `description: ${formatYamlString(description)}`,
    `date: ${date}`,
    "tags:"
  ];

  for (const tag of tags) {
    lines.push(`  - ${formatYamlString(tag)}`);
  }

  lines.push(`layout: layouts/post.njk`);

  const standardKeys = new Set(["title", "description", "date", "tags", "layout"]);
  for (const [key, val] of Object.entries(data)) {
    if (standardKeys.has(key) || STRIPPED_FRONTMATTER_KEYS.has(key)) {
      continue;
    }
    if (Array.isArray(val)) {
      if (val.length === 0) {
        continue;
      }
      lines.push(`${key}:`);
      for (const item of val) {
        lines.push(`  - ${formatYamlString(String(item))}`);
      }
    } else if (typeof val === "boolean") {
      lines.push(`${key}: ${val ? "true" : "false"}`);
    } else if (val !== undefined && val !== null && String(val).trim() !== "") {
      lines.push(`${key}: ${formatYamlString(String(val))}`);
    }
  }

  lines.push("---");
  return lines.join("\n");
}

/**
 * Resolve an attachment path using the vault's lookup order.
 * @param {string} targetRaw
 * @param {string} noteDir
 * @param {string} vaultRoot
 * @returns {string}
 */
function resolveAttachmentPath(targetRaw, noteDir, vaultRoot) {
  const normalizedTarget = decodeURIComponent(targetRaw.trim()).replace(/\//g, path.sep);
  const baseName = path.basename(normalizedTarget);

  const candidates = [
    path.resolve(noteDir, "attachments", normalizedTarget),
    path.resolve(noteDir, "attachments", baseName),
    path.resolve(noteDir, normalizedTarget),
    path.resolve(vaultRoot, normalizedTarget),
    path.resolve(vaultRoot, "attachments", baseName)
  ];

  const uniqueCandidates = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const key = candidate.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      uniqueCandidates.push(candidate);
    }
  }

  for (const candidate of uniqueCandidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  throw new Error(
    `Missing referenced image "${targetRaw}". Checked:\n  - ${uniqueCandidates.join("\n  - ")}`
  );
}

/**
 * Parse Obsidian embed pipe metadata into alt text (ignoring pure size specs like 400 or 400x300).
 * @param {string} metaRaw
 * @returns {string}
 */
function parseEmbedAltText(metaRaw) {
  if (!metaRaw) {
    return "";
  }
  const parts = metaRaw.split("|").map((p) => p.trim()).filter((p) => p.length > 0);
  const kept = [];
  for (const part of parts) {
    if (/^\d+(?:x\d+)?$/i.test(part)) {
      continue;
    }
    kept.push(part);
  }
  return kept.join(" ");
}

/**
 * Convert a published URL or slug into a safe root-relative post URL.
 * @param {string} rawUrl
 * @param {string} fallbackSlug
 * @returns {string}
 */
function toRelativePostUrl(rawUrl, fallbackSlug) {
  const trimmed = String(rawUrl || "").trim();
  if (trimmed !== "") {
    try {
      const parsed = new URL(trimmed, SITE_BASE_URL);
      let pathname = parsed.pathname.replace(/\/{2,}/g, "/");
      if (!pathname.startsWith("/")) {
        pathname = `/${pathname}`;
      }
      if (!pathname.endsWith("/") && path.extname(pathname) === "") {
        pathname = `${pathname}/`;
      }
      return pathname;
    } catch {
      // Fall through to slug-based relative URL.
    }
  }
  return fallbackSlug !== "" ? `/posts/${fallbackSlug}/` : "";
}

/**
 * Locate the vault's "Blog Post Ideas" directory.
 * @param {string} vaultRoot
 * @param {string} noteDir
 * @returns {string | null}
 */
function findBlogPostsDir(vaultRoot, noteDir) {
  const targetLower = DEFAULT_BLOG_POSTS_DIR_NAME.toLowerCase();
  const directCandidate = path.join(vaultRoot, DEFAULT_BLOG_POSTS_DIR_NAME);
  if (fs.existsSync(directCandidate) && fs.statSync(directCandidate).isDirectory()) {
    return directCandidate;
  }

  if (fs.existsSync(vaultRoot) && fs.statSync(vaultRoot).isDirectory()) {
    const entries = fs.readdirSync(vaultRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.toLowerCase() === targetLower) {
        return path.join(vaultRoot, entry.name);
      }
    }
  }

  let currentDir = path.resolve(noteDir);
  const resolvedVault = path.resolve(vaultRoot);
  while (true) {
    if (path.basename(currentDir).toLowerCase() === targetLower) {
      return currentDir;
    }
    if (currentDir.toLowerCase() === resolvedVault.toLowerCase()) {
      break;
    }
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }

  return null;
}

/**
 * Recursively collect Markdown files inside a directory, skipping hidden entries.
 * @param {string} dirPath
 * @returns {string[]}
 */
function collectMarkdownFiles(dirPath) {
  const results = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(fullPath));
    } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".md") {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Normalize frontmatter aliases/alias into a string array.
 * @param {Record<string, unknown>} data
 * @returns {string[]}
 */
function normalizeAliases(data) {
  const raw = data.aliases !== undefined ? data.aliases : data.alias;
  const list = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const cleaned = String(item).trim();
      if (cleaned !== "") {
        list.push(cleaned);
      }
    }
  } else if (typeof raw === "string" && raw.trim() !== "") {
    list.push(raw.trim());
  }
  return list;
}

/**
 * Build an index of Markdown notes inside the "Blog Post Ideas" directory.
 * @param {string} vaultRoot
 * @param {string} noteDir
 * @param {string} repoDir
 * @returns {{ dir: string | null, byRelPath: Map<string, object>, byBasename: Map<string, object>, byTitle: Map<string, object>, byAlias: Map<string, object> }}
 */
function buildBlogPostIndex(vaultRoot, noteDir, repoDir) {
  const index = {
    dir: null,
    byRelPath: new Map(),
    byBasename: new Map(),
    byTitle: new Map(),
    byAlias: new Map()
  };

  const blogPostsDir = findBlogPostsDir(vaultRoot, noteDir);
  if (blogPostsDir === null) {
    return index;
  }

  index.dir = blogPostsDir;
  const files = collectMarkdownFiles(blogPostsDir);

  for (const filePath of files) {
    let parsed;
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      parsed = parseMarkdownDocument(raw);
    } catch {
      continue;
    }

    const data = parsed.hasFrontmatter ? parsed.data : {};
    const basename = path.basename(filePath, path.extname(filePath));
    const relPath = path.relative(blogPostsDir, filePath).replace(/\\/g, "/");
    const relPathNoExt = relPath.replace(/\.md$/i, "");
    const title = typeof data.title === "string" ? data.title.trim() : "";
    const aliases = normalizeAliases(data);
    const rawSlugSource =
      typeof data.slug === "string" && data.slug.trim() !== ""
        ? data.slug.trim()
        : title !== ""
          ? title
          : basename;
    const slug = slugify(rawSlugSource);
    const publishedUrl = typeof data.published_url === "string" ? data.published_url.trim() : "";
    const relativeUrl = toRelativePostUrl(publishedUrl, slug);
    const rawStatus = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
    const isPublishedStatus =
      rawStatus === "published" || (rawStatus === "" && data.published === true);

    let repoPostExists = false;
    if (repoDir && slug !== "") {
      repoPostExists = fs.existsSync(path.join(repoDir, "posts", `${slug}.md`));
    }
    if (!repoPostExists && repoDir && relativeUrl.startsWith("/posts/")) {
      const urlSlug = relativeUrl.replace(/^\/posts\//, "").replace(/\/+$/, "");
      if (urlSlug !== "" && !urlSlug.includes("/")) {
        repoPostExists = fs.existsSync(path.join(repoDir, "posts", `${urlSlug}.md`));
      }
    }

    const record = {
      filePath,
      basename,
      relPathNoExt,
      title,
      aliases,
      slug,
      relativeUrl,
      isLinkable: relativeUrl !== "" && (publishedUrl !== "" || isPublishedStatus || repoPostExists)
    };

    const relKey = relPathNoExt.toLowerCase();
    if (!index.byRelPath.has(relKey)) {
      index.byRelPath.set(relKey, record);
    }

    const baseKey = basename.toLowerCase();
    if (!index.byBasename.has(baseKey)) {
      index.byBasename.set(baseKey, record);
    }

    if (title !== "") {
      const titleKey = title.toLowerCase();
      if (!index.byTitle.has(titleKey)) {
        index.byTitle.set(titleKey, record);
      }
    }

    for (const alias of aliases) {
      const aliasKey = alias.toLowerCase();
      if (!index.byAlias.has(aliasKey)) {
        index.byAlias.set(aliasKey, record);
      }
    }
  }

  return index;
}

/**
 * Look up a wikilink target in the blog post index.
 * @param {string} rawTarget
 * @param {{ dir: string | null, byRelPath: Map<string, object>, byBasename: Map<string, object>, byTitle: Map<string, object>, byAlias: Map<string, object> } | null} postIndex
 * @returns {object | null}
 */
function lookupBlogPost(rawTarget, postIndex) {
  if (!postIndex || postIndex.dir === null) {
    return null;
  }

  let normalized = rawTarget.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const prefixPattern = new RegExp(`^${DEFAULT_BLOG_POSTS_DIR_NAME}/`, "i");
  normalized = normalized.replace(prefixPattern, "");
  normalized = normalized.replace(/\.md$/i, "");

  const key = normalized.toLowerCase();
  if (key === "") {
    return null;
  }

  if (postIndex.byRelPath.has(key)) {
    return postIndex.byRelPath.get(key);
  }
  if (postIndex.byBasename.has(key)) {
    return postIndex.byBasename.get(key);
  }
  if (postIndex.byTitle.has(key)) {
    return postIndex.byTitle.get(key);
  }
  if (postIndex.byAlias.has(key)) {
    return postIndex.byAlias.get(key);
  }

  const baseOnly = path.posix.basename(key);
  if (baseOnly !== key && postIndex.byBasename.has(baseOnly)) {
    return postIndex.byBasename.get(baseOnly);
  }

  return null;
}

/**
 * Resolve an Obsidian wikilink to a root-relative blog post link when it targets a published post.
 * Falls back to plain text for non-blog notes or unpublished drafts (emitting a warning for drafts).
 * @param {string} inner
 * @param {{ dir: string | null, byRelPath: Map<string, object>, byBasename: Map<string, object>, byTitle: Map<string, object>, byAlias: Map<string, object> } | null} postIndex
 * @param {string | null} currentNotePath
 * @param {string[]} warnings
 * @param {Set<string>} seenWarnings
 * @returns {string}
 */
function resolveWikilink(inner, postIndex, currentNotePath, warnings, seenWarnings) {
  const pipeIdx = inner.indexOf("|");
  const targetAndHeading = pipeIdx !== -1 ? inner.slice(0, pipeIdx).trim() : inner.trim();
  const alias = pipeIdx !== -1 ? inner.slice(pipeIdx + 1).trim() : "";

  const hashIdx = targetAndHeading.indexOf("#");
  const notePart = hashIdx !== -1 ? targetAndHeading.slice(0, hashIdx).trim() : targetAndHeading;
  const headingPart = hashIdx !== -1 ? targetAndHeading.slice(hashIdx + 1).trim() : "";

  const fallbackText =
    alias !== ""
      ? alias
      : notePart !== ""
        ? notePart
        : headingPart !== ""
          ? headingPart.startsWith("^")
            ? headingPart.slice(1).trim()
            : headingPart
          : inner.trim();

  if (notePart === "" && headingPart !== "") {
    const anchorFragment = formatAnchorFragment(headingPart);
    if (anchorFragment !== "") {
      const label =
        alias !== ""
          ? alias
          : headingPart.startsWith("^")
            ? headingPart.slice(1).trim()
            : headingPart;
      return `[${label}](#${anchorFragment})`;
    }
    return fallbackText;
  }

  const targetPost = lookupBlogPost(notePart, postIndex);
  if (targetPost === null) {
    return fallbackText;
  }

  const isSelfLink =
    currentNotePath !== null &&
    path.resolve(targetPost.filePath).toLowerCase() === path.resolve(currentNotePath).toLowerCase();

  if (isSelfLink && headingPart !== "") {
    const anchorFragment = formatAnchorFragment(headingPart);
    if (anchorFragment !== "") {
      const label =
        alias !== ""
          ? alias
          : headingPart.startsWith("^")
            ? headingPart.slice(1).trim()
            : headingPart;
      return `[${label}](#${anchorFragment})`;
    }
    return fallbackText;
  }

  if (!isSelfLink && !targetPost.isLinkable) {
    const warningMsg = `Internal link "[[${inner.trim()}]]" matched "${targetPost.basename}" in ${DEFAULT_BLOG_POSTS_DIR_NAME}, but it is not published yet; flattened to plain text.`;
    pushUniqueWarning(warnings, seenWarnings, warningMsg);
    return fallbackText;
  }

  let href = targetPost.relativeUrl;
  if (headingPart !== "") {
    const anchorFragment = formatAnchorFragment(headingPart);
    if (anchorFragment !== "") {
      href = `${href}#${anchorFragment}`;
    }
  }

  const label = alias !== "" ? alias : targetPost.title !== "" ? targetPost.title : targetPost.basename;
  return `[${label}](${href})`;
}

/**
 * Transform Obsidian markdown content (images, comments, wikilinks) while preserving fenced code blocks.
 * @param {string} body
 * @param {string} slug
 * @param {string} noteDir
 * @param {string} vaultRoot
 * @param {{ postIndex?: object | null, currentNotePath?: string | null, warnings?: string[] }} [options]
 * @returns {{ markdown: string, images: Array<{ sourcePath: string, targetRelPath: string, filename: string }> }}
 */
function transformMarkdownBody(body, slug, noteDir, vaultRoot, options = {}) {
  const normalizedBody = body.replace(/\r\n/g, "\n");
  const lines = normalizedBody.split("\n");
  const segments = [];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let currentLines = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
    if (!inFence) {
      if (fenceMatch) {
        if (currentLines.length > 0) {
          segments.push({ type: "text", content: currentLines.join("\n") });
          currentLines = [];
        }
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        currentLines.push(line);
      } else {
        currentLines.push(line);
      }
    } else {
      currentLines.push(line);
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        segments.push({ type: "code", content: currentLines.join("\n") });
        currentLines = [];
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
    }
  }

  if (currentLines.length > 0) {
    segments.push({ type: inFence ? "code" : "text", content: currentLines.join("\n") });
  }

  const imageMap = new Map();
  const usedFilenames = new Map();
  const postIndex = options.postIndex || null;
  const currentNotePath = options.currentNotePath || null;
  const warnings = Array.isArray(options.warnings) ? options.warnings : [];
  const seenWarnings = new Set();

  const registerImage = (targetRaw) => {
    const sourcePath = resolveAttachmentPath(targetRaw, noteDir, vaultRoot);
    const sourceKey = sourcePath.toLowerCase();
    if (imageMap.has(sourceKey)) {
      return imageMap.get(sourceKey);
    }

    let candidateName = sanitizeAssetFilename(path.basename(sourcePath));
    const ext = path.extname(candidateName);
    const base = path.basename(candidateName, ext);
    let counter = 2;
    while (usedFilenames.has(candidateName.toLowerCase())) {
      candidateName = `${base}-${counter}${ext}`;
      counter += 1;
    }

    const targetRelPath = `img/posts/${slug}/${candidateName}`;
    const record = {
      sourcePath,
      targetRelPath,
      filename: candidateName
    };
    usedFilenames.set(candidateName.toLowerCase(), sourceKey);
    imageMap.set(sourceKey, record);
    return record;
  };

  const transformedSegments = [];
  const definedBlockIds = new Set();
  for (const segment of segments) {
    if (segment.type === "code") {
      transformedSegments.push({ type: "code", content: segment.content });
      continue;
    }

    let text = segment.content;

    // Strip Obsidian comments %%...%% outside code fences.
    text = text.replace(/%%[\s\S]*?%%/g, "");

    // Convert Obsidian block IDs (^anchor-id) to inline HTML anchor spans.
    text = transformBlockIds(text, definedBlockIds, warnings, seenWarnings);

    // Rewrite Obsidian image embeds ![[target]] or ![[target|alt]].
    text = text.replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (full, target, meta) => {
      const ext = path.extname(target.trim()).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(ext)) {
        return full;
      }
      const imgRecord = registerImage(target.trim());
      const alt = parseEmbedAltText(meta);
      return `![${alt}](/img/posts/${slug}/${imgRecord.filename})`;
    });

    // Rewrite local Markdown image links pointing to attachments/ or ./attachments/.
    text = text.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (full, alt, href, titleAttr) => {
      const trimmedHref = href.trim();
      if (/^(?:https?:|data:|\/)/i.test(trimmedHref)) {
        return full;
      }
      const cleanHref = trimmedHref.replace(/^<|>$/g, "");
      const ext = path.extname(cleanHref.split(/[?#]/)[0]).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(ext)) {
        return full;
      }
      const normalized = cleanHref.replace(/\\/g, "/");
      if (!normalized.startsWith("attachments/") && !normalized.startsWith("./attachments/")) {
        return full;
      }
      const imgRecord = registerImage(cleanHref);
      const titleSuffix = titleAttr ? ` "${titleAttr}"` : "";
      return `![${alt}](/img/posts/${slug}/${imgRecord.filename}${titleSuffix})`;
    });

    // Resolve wikilinks targeting published blog posts to root-relative URLs; flatten the rest.
    text = text.replace(/\[\[([^\]]+)\]\]/g, (_, inner) => {
      return resolveWikilink(inner, postIndex, currentNotePath, warnings, seenWarnings);
    });

    transformedSegments.push({ type: "text", content: text });
  }

  validateSamePageAnchors(transformedSegments, definedBlockIds, warnings, seenWarnings);

  const joined =
    transformedSegments.map((segment) => segment.content).join("\n").replace(/^\n+/, "").trimEnd() +
    "\n";
  return {
    markdown: joined,
    images: Array.from(imageMap.values())
  };
}

/**
 * Update the original Obsidian note's frontmatter after a successful publish.
 * @param {string} filePath
 * @param {string} publishedUrl
 */
function markObsidianNotePublished(filePath, publishedUrl) {
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = parseMarkdownDocument(raw);
  if (!parsed.hasFrontmatter) {
    return;
  }

  const updatedLines = [];
  const updates = new Map([
    ["status", "status: published"],
    ["published_url", `published_url: ${formatYamlString(publishedUrl)}`]
  ]);
  const removedKeys = new Set(["draft", "published"]);
  const seenKeys = new Set();

  for (const line of parsed.frontmatterLines) {
    const match = line.match(/^([A-Za-z0-9_-]+)\s*:/);
    if (match && removedKeys.has(match[1])) {
      continue;
    }
    if (match && updates.has(match[1])) {
      const key = match[1];
      if (!seenKeys.has(key)) {
        updatedLines.push(updates.get(key));
        seenKeys.add(key);
      }
    } else {
      updatedLines.push(line);
    }
  }

  for (const [key, formattedLine] of updates.entries()) {
    if (!seenKeys.has(key)) {
      updatedLines.push(formattedLine);
    }
  }

  const eol = parsed.eol;
  const output = `---${eol}${updatedLines.join(eol)}${eol}---${eol}${parsed.body}`;
  fs.writeFileSync(filePath, output, "utf8");
}

/**
 * Execute a git command in the target repository.
 * @param {string} repoDir
 * @param {string[]} args
 * @returns {string}
 */
function runGit(repoDir, args) {
  try {
    return execFileSync("git", args, {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();
  } catch (err) {
    const stderr = err && err.stderr ? String(err.stderr).trim() : "";
    const stdout = err && err.stdout ? String(err.stdout).trim() : "";
    const detail = stderr || stdout || (err instanceof Error ? err.message : String(err));
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
}

/**
 * Check if a git ref exists without throwing.
 * @param {string} repoDir
 * @param {string} ref
 * @returns {boolean}
 */
function gitRefExists(repoDir, ref) {
  try {
    execFileSync("git", ["show-ref", "--verify", "--quiet", ref], {
      cwd: repoDir,
      stdio: ["ignore", "ignore", "ignore"]
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if a branch exists on origin via ls-remote.
 * @param {string} repoDir
 * @param {string} branchName
 * @returns {boolean}
 */
function remoteBranchExists(repoDir, branchName) {
  try {
    const out = execFileSync("git", ["ls-remote", "--heads", "origin", branchName], {
      cwd: repoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();
    return out.length > 0;
  } catch {
    return false;
  }
}

/**
 * Run Eleventy production build verification.
 * @param {string} repoDir
 */
function runEleventyBuild(repoDir) {
  try {
    if (process.platform === "win32") {
      execFileSync("cmd.exe", ["/c", "npm", "run", "build"], {
        cwd: repoDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      });
    } else {
      execFileSync("npm", ["run", "build"], {
        cwd: repoDir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      });
    }
  } catch (err) {
    const stderr = err && err.stderr ? String(err.stderr).trim() : "";
    const stdout = err && err.stdout ? String(err.stdout).trim() : "";
    const detail = stderr || stdout || (err instanceof Error ? err.message : String(err));
    throw new Error(`Eleventy build verification failed:\n${detail}`);
  }
}

/**
 * Write post file and attachment images into the repository.
 * @param {string} repoDir
 * @param {string} postRelPath
 * @param {string} fullPostContent
 * @param {Array<{ sourcePath: string, targetRelPath: string }>} images
 * @returns {{ createdFiles: string[], modifiedFiles: string[] }}
 */
function writePostAssetsToRepo(repoDir, postRelPath, fullPostContent, images) {
  const createdFiles = [];
  const modifiedFiles = [];

  const postAbsPath = path.join(repoDir, postRelPath);
  const postExisted = fs.existsSync(postAbsPath);
  fs.mkdirSync(path.dirname(postAbsPath), { recursive: true });
  fs.writeFileSync(postAbsPath, fullPostContent, "utf8");
  if (postExisted) {
    modifiedFiles.push(postRelPath);
  } else {
    createdFiles.push(postRelPath);
  }

  for (const img of images) {
    const destAbsPath = path.join(repoDir, img.targetRelPath);
    const imgExisted = fs.existsSync(destAbsPath);
    fs.mkdirSync(path.dirname(destAbsPath), { recursive: true });
    fs.copyFileSync(img.sourcePath, destAbsPath);
    if (imgExisted) {
      modifiedFiles.push(img.targetRelPath);
    } else {
      createdFiles.push(img.targetRelPath);
    }
  }

  return { createdFiles, modifiedFiles };
}

/**
 * Roll back uncommitted post/asset edits and restore the starting branch on failure.
 * @param {string} repoDir
 * @param {string[]} createdFiles
 * @param {string | null} newlyCreatedBranch
 * @param {string} restoreBranch
 */
function rollbackRepoChanges(repoDir, createdFiles, newlyCreatedBranch, restoreBranch) {
  try {
    runGit(repoDir, ["reset", "--hard", "HEAD"]);
  } catch {
    // Best-effort cleanup.
  }

  for (const relPath of createdFiles) {
    const absPath = path.join(repoDir, relPath);
    if (fs.existsSync(absPath)) {
      try {
        fs.unlinkSync(absPath);
      } catch {
        // Ignore cleanup failures.
      }
    }
  }

  try {
    const current = runGit(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (current !== restoreBranch && gitRefExists(repoDir, `refs/heads/${restoreBranch}`)) {
      runGit(repoDir, ["checkout", restoreBranch]);
    }
  } catch {
    // Best-effort branch restore.
  }

  if (newlyCreatedBranch !== null && gitRefExists(repoDir, `refs/heads/${newlyCreatedBranch}`)) {
    try {
      runGit(repoDir, ["branch", "-D", newlyCreatedBranch]);
    } catch {
      // Ignore branch cleanup failure.
    }
  }
}

/**
 * Check if any staged changes exist in git index.
 * @param {string} repoDir
 * @returns {boolean}
 */
function hasStagedChanges(repoDir) {
  try {
    execFileSync("git", ["diff", "--cached", "--quiet"], {
      cwd: repoDir,
      stdio: ["ignore", "ignore", "ignore"]
    });
    return false;
  } catch {
    return true;
  }
}

/**
 * Switch to or create the post/<slug> branch.
 * @param {string} repoDir
 * @param {string} postBranch
 * @param {boolean} noPush
 * @returns {boolean} True if a brand-new local branch was created.
 */
function checkoutPostBranch(repoDir, postBranch, noPush) {
  if (gitRefExists(repoDir, `refs/heads/${postBranch}`)) {
    runGit(repoDir, ["checkout", postBranch]);
    if (!noPush && remoteBranchExists(repoDir, postBranch)) {
      runGit(repoDir, ["fetch", "origin", postBranch]);
      runGit(repoDir, ["merge", "--ff-only", `origin/${postBranch}`]);
    }
    return false;
  }

  if (!noPush && remoteBranchExists(repoDir, postBranch)) {
    runGit(repoDir, ["fetch", "origin", postBranch]);
    runGit(repoDir, ["checkout", "-b", postBranch, `origin/${postBranch}`]);
    return true;
  }

  runGit(repoDir, ["checkout", "-b", postBranch, "master"]);
  return true;
}

/**
 * Walk up from notePath to locate the nearest Obsidian vault root (.obsidian dir).
 * Falls back to the note's directory if no .obsidian folder is found.
 * @param {string} notePath
 * @returns {string}
 */
function detectVaultRoot(notePath) {
  let currentDir = path.dirname(notePath);
  while (true) {
    if (fs.existsSync(path.join(currentDir, ".obsidian"))) {
      return currentDir;
    }
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      break;
    }
    currentDir = parentDir;
  }
  return path.dirname(notePath);
}

/**
 * Check whether a local TCP port is already accepting connections.
 * @param {number} port
 * @param {string} host
 * @returns {Promise<boolean>}
 */
function isLocalPortOpen(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;

    const finish = (result) => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve(result);
      }
    };

    socket.setTimeout(500);
    socket.once("connect", () => {
      finish(true);
    });
    socket.once("timeout", () => {
      finish(false);
    });
    socket.once("error", () => {
      finish(false);
    });
  });
}

/**
 * Verify whether a listening port is serving this Eleventy site.
 * Throws if another application is already occupying the port.
 * @param {number} port
 * @param {string} host
 * @returns {Promise<boolean>}
 */
async function isEleventyServerRunning(port, host = "127.0.0.1") {
  const open = await isLocalPortOpen(port, host);
  if (!open) {
    return false;
  }

  const probe = await new Promise((resolve) => {
    const req = http.get(
      {
        host,
        port,
        path: "/",
        timeout: 1000
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (body.length < 8192) {
            body += chunk;
          }
        });
        res.on("end", () => {
          resolve({
            ok: res.statusCode === 200 && body.includes("Robert Max Rees")
          });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false });
    });

    req.on("error", () => {
      resolve({ ok: false });
    });
  });

  if (!probe.ok) {
    throw new Error(
      `Port ${port} is already in use by another application (not this Eleventy site). Stop that process or configure a different Preview Port in Eleventy Publisher settings (or --port).`
    );
  }

  return true;
}

/**
 * Launch a new Command Prompt window running the local Eleventy dev server.
 * @param {string} repoDir
 * @param {number} previewPort
 */
function launchEleventyPreviewTerminal(repoDir, previewPort) {
  const serveCommand = `npx @11ty/eleventy --watch --serve --port=${previewPort}`;
  if (process.platform === "win32") {
    const child = spawn(
      "cmd.exe",
      ["/c", "start", "Eleventy Preview", "/D", repoDir, "cmd.exe", "/k", serveCommand],
      {
        cwd: repoDir,
        detached: true,
        stdio: "ignore",
        windowsHide: false
      }
    );
    child.unref();
    return;
  }

  const child = spawn("npx", ["@11ty/eleventy", "--watch", "--serve", `--port=${previewPort}`], {
    cwd: repoDir,
    detached: true,
    stdio: "ignore"
  });
  child.unref();
}

/**
 * Main CLI execution entrypoint.
 */
async function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultRepoDir = path.resolve(scriptDir, "..");

  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      mode: { type: "string", default: "preview" },
      repo: { type: "string", default: defaultRepoDir },
      vault: { type: "string" },
      slug: { type: "string" },
      port: { type: "string", default: String(DEFAULT_PREVIEW_PORT) },
      "dry-run": { type: "boolean", default: false },
      "no-push": { type: "boolean", default: false },
      "no-launch": { type: "boolean", default: false },
      "keep-branch": { type: "boolean", default: false },
      "allow-draft": { type: "boolean", default: false },
      json: { type: "boolean", default: false }
    },
    strict: true
  });

  const emit = (payload, exitCode) => {
    if (values.json) {
      console.log(JSON.stringify(payload));
    } else if (payload.ok) {
      console.log(payload.message);
      if (payload.warnings.length > 0) {
        console.log(`Warnings: ${payload.warnings.join(" | ")}`);
      }
      if (payload.previewUrl) {
        console.log(`Local Preview: ${payload.previewUrl}`);
      }
      if (payload.compareUrl) {
        console.log(`Compare: ${payload.compareUrl}`);
      }
      if (payload.publishedUrl) {
        console.log(`Published URL: ${payload.publishedUrl}`);
      }
      if (payload.actionsUrl) {
        console.log(`Actions: ${payload.actionsUrl}`);
      }
    } else {
      console.error(`Error: ${payload.error}`);
    }
    process.exit(exitCode);
  };

  try {
    if (!values.file || values.file.trim() === "") {
      throw new Error("Missing required --file <path> argument.");
    }

    const mode = values.mode.toLowerCase();
    if (mode !== "preview" && mode !== "publish") {
      throw new Error(`Invalid --mode "${values.mode}". Expected "preview" or "publish".`);
    }

    const previewPort = Number(values.port);
    if (!Number.isInteger(previewPort) || previewPort < 1024 || previewPort > 65535) {
      throw new Error(`Invalid --port "${values.port}". Expected an integer between 1024 and 65535.`);
    }

    const notePath = path.resolve(values.file);
    if (!fs.existsSync(notePath) || !fs.statSync(notePath).isFile()) {
      throw new Error(`Note file not found: ${notePath}`);
    }

    const repoDir = path.resolve(values.repo);
    if (!fs.existsSync(path.join(repoDir, ".git"))) {
      throw new Error(`Not a git repository: ${repoDir}`);
    }

    const vaultRoot =
      values.vault && values.vault.trim() !== ""
        ? path.resolve(values.vault)
        : detectVaultRoot(notePath);
    const noteDir = path.dirname(notePath);
    const rawNote = fs.readFileSync(notePath, "utf8");
    const parsed = parseMarkdownDocument(rawNote);
    const warnings = [];

    if (!parsed.hasFrontmatter) {
      throw new Error("Note is missing YAML frontmatter (--- ... ---).");
    }

    const title = typeof parsed.data.title === "string" ? parsed.data.title.trim() : "";
    if (title === "") {
      throw new Error("Frontmatter 'title' is required and cannot be empty.");
    }

    const description =
      typeof parsed.data.description === "string" ? parsed.data.description.trim() : "";
    if (description === "") {
      throw new Error("Frontmatter 'description' is required and cannot be empty.");
    }

    const rawStatus =
      typeof parsed.data.status === "string" ? parsed.data.status.trim().toLowerCase() : "";
    const isDraftLike =
      rawStatus === "draft" ||
      rawStatus === "idea" ||
      (rawStatus === "" && parsed.data.draft === true);
    const effectiveStatusLabel = rawStatus !== "" ? `status: ${rawStatus}` : "draft: true";

    if (isDraftLike && mode === "publish" && !values["allow-draft"]) {
      throw new Error(
        `Cannot publish while '${effectiveStatusLabel}' is set. Change status to 'published' or 'other' (or pass --allow-draft) first.`
      );
    }
    if (isDraftLike && mode === "preview") {
      warnings.push(`Note is marked ${effectiveStatusLabel} (allowed in preview mode).`);
    }

    const date = normalizeDate(parsed.data.date);
    const tags = normalizeTags(parsed.data.tags);

    const rawSlugSource =
      values.slug && values.slug.trim() !== ""
        ? values.slug.trim()
        : typeof parsed.data.slug === "string" && parsed.data.slug.trim() !== ""
          ? parsed.data.slug.trim()
          : title;

    const slug = slugify(rawSlugSource);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new Error(`Generated slug "${slug}" is invalid.`);
    }

    const postIndex = buildBlogPostIndex(vaultRoot, noteDir, repoDir);
    const transformed = transformMarkdownBody(parsed.body, slug, noteDir, vaultRoot, {
      postIndex,
      currentNotePath: notePath,
      warnings
    });
    const frontmatterBlock = serializePostFrontmatter(
      parsed.data,
      title,
      description,
      date,
      tags
    );
    const finalPostContent = `${frontmatterBlock}\n\n${transformed.markdown}`;
    const postRelPath = `posts/${slug}.md`;
    const postBranch = `post/${slug}`;
    const copiedImages = transformed.images.map((img) => img.targetRelPath);

    if (values["dry-run"]) {
      emit(
        {
          ok: true,
          mode,
          dryRun: true,
          slug,
          branch: postBranch,
          postPath: postRelPath,
          copiedImages,
          previewUrl: `http://localhost:${previewPort}/posts/${slug}/`,
          publishedUrl: `${SITE_BASE_URL}/posts/${slug}/`,
          compareUrl: `${REPO_GITHUB_BASE}/compare/master...${postBranch}`,
          actionsUrl: `${REPO_GITHUB_BASE}/actions`,
          serverLaunched: false,
          serverAlreadyRunning: false,
          warnings,
          previewFrontmatter: frontmatterBlock,
          message: `Dry run succeeded for "${title}" (${postRelPath}, ${copiedImages.length} image(s)).`
        },
        0
      );
      return;
    }

    // Fail-fast git pre-flight checks.
    const dirtyStatus = runGit(repoDir, ["status", "--porcelain"]);
    if (dirtyStatus !== "") {
      throw new Error(
        `Repository working tree is not clean. Commit or stash changes first:\n${dirtyStatus}`
      );
    }

    if (!gitRefExists(repoDir, "refs/heads/master")) {
      throw new Error("Local 'master' branch does not exist.");
    }

    const currentBranch = runGit(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (currentBranch !== "master" && currentBranch !== postBranch) {
      throw new Error(
        `Repository is on branch "${currentBranch}". Switch to clean "master" (or "${postBranch}") before publishing or previewing.`
      );
    }

    const noPush = values["no-push"];
    if (!noPush && currentBranch === "master") {
      runGit(repoDir, ["fetch", "origin", "master"]);
      runGit(repoDir, ["pull", "--ff-only", "origin", "master"]);
    }

    let createdBranchName = null;
    let writtenFiles = { createdFiles: [], modifiedFiles: [] };

    try {
      const createdNewBranch = checkoutPostBranch(repoDir, postBranch, noPush);
      if (createdNewBranch) {
        createdBranchName = postBranch;
      }

      const postAlreadyInGit = fs.existsSync(path.join(repoDir, postRelPath));
      writtenFiles = writePostAssetsToRepo(
        repoDir,
        postRelPath,
        finalPostContent,
        transformed.images
      );

      runEleventyBuild(repoDir);

      const stageTargets = [postRelPath];
      if (transformed.images.length > 0) {
        stageTargets.push(`img/posts/${slug}`);
      }
      runGit(repoDir, ["add", "--", ...stageTargets]);

      let committedPreview = false;
      if (hasStagedChanges(repoDir)) {
        const commitMsg =
          mode === "publish"
            ? `Prepare post for publish: ${title}`
            : postAlreadyInGit
              ? `Update preview post: ${title}`
              : `Preview post: ${title}`;
        runGit(repoDir, ["commit", "-m", commitMsg]);
        committedPreview = true;
      }

      if (mode === "preview") {
        if (!noPush) {
          runGit(repoDir, ["push", "-u", "origin", postBranch]);
        }

        const previewUrl = `http://localhost:${previewPort}/posts/${slug}/`;
        let serverAlreadyRunning = false;
        let serverLaunched = false;

        if (!values["no-launch"]) {
          serverAlreadyRunning = await isEleventyServerRunning(previewPort);
          if (!serverAlreadyRunning) {
            launchEleventyPreviewTerminal(repoDir, previewPort);
            serverLaunched = true;
          }
        }

        const serverStatusText = serverLaunched
          ? `Started local Eleventy server in a new Command Prompt at ${previewUrl}.`
          : serverAlreadyRunning
            ? `Local Eleventy server is already running (auto-reloaded at ${previewUrl}).`
            : `Local server launch skipped (--no-launch).`;

        const branchStatusText = committedPreview
          ? `Switched to branch "${postBranch}"${noPush ? "" : " and pushed"}.`
          : `On branch "${postBranch}" (already up to date).`;

        const compareUrl = noPush ? null : `${REPO_GITHUB_BASE}/compare/master...${postBranch}`;
        emit(
          {
            ok: true,
            mode: "preview",
            dryRun: false,
            slug,
            branch: postBranch,
            postPath: postRelPath,
            copiedImages,
            previewUrl,
            publishedUrl: null,
            compareUrl,
            actionsUrl: null,
            serverLaunched,
            serverAlreadyRunning,
            warnings,
            message: `${branchStatusText} ${serverStatusText}`
          },
          0
        );
        return;
      }

      // Publish mode: switch to master, sync with origin, merge post/<slug> cleanly, verify build, and push.
      runGit(repoDir, ["checkout", "master"]);
      if (!noPush) {
        runGit(repoDir, ["fetch", "origin", "master"]);
        runGit(repoDir, ["pull", "--ff-only", "origin", "master"]);
      }

      try {
        runGit(repoDir, ["merge", "--no-ff", postBranch, "-m", `Publish post: ${title}`]);
      } catch (mergeErr) {
        try {
          runGit(repoDir, ["merge", "--abort"]);
        } catch {
          // Ignore if merge wasn't in progress.
        }
        throw mergeErr;
      }

      runEleventyBuild(repoDir);

      if (!noPush) {
        runGit(repoDir, ["push", "origin", "master"]);
      }

      if (!values["keep-branch"]) {
        runGit(repoDir, ["branch", "-d", postBranch]);
        if (!noPush && remoteBranchExists(repoDir, postBranch)) {
          runGit(repoDir, ["push", "origin", "--delete", postBranch]);
        }
      }

      const publishedUrl = `${SITE_BASE_URL}/posts/${slug}/`;
      markObsidianNotePublished(notePath, publishedUrl);

      emit(
        {
          ok: true,
          mode: "publish",
          dryRun: false,
          slug,
          branch: "master",
          postPath: postRelPath,
          copiedImages,
          previewUrl: null,
          publishedUrl,
          compareUrl: null,
          actionsUrl: `${REPO_GITHUB_BASE}/actions`,
          serverLaunched: false,
          serverAlreadyRunning: false,
          warnings,
          message: noPush
            ? `Merged "${postBranch}" into local master (--no-push skipped remote push).`
            : `Published "${title}" to master and triggered GitHub Pages deploy.`
        },
        0
      );
    } catch (innerErr) {
      rollbackRepoChanges(repoDir, writtenFiles.createdFiles, createdBranchName, currentBranch);
      throw innerErr;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emit(
      {
        ok: false,
        error: message
      },
      1
    );
  }
}

void main();
