"use strict";

const {
  Plugin,
  Modal,
  PluginSettingTab,
  Setting,
  Notice,
  TFile,
  Platform,
  requestUrl
} = require("obsidian");

const SITE_BASE_URL = "https://www.robertmaxrees.com";
const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_MEDIA_WARN_BYTES = 10 * 1024 * 1024;
const GITHUB_MEDIA_MAX_BYTES = 20 * 1024 * 1024;

const DEFAULT_SETTINGS = {
  // Quick Posts (Mobile & Desktop)
  githubOwner: "robertmaxrees",
  githubRepo: "robertmaxrees.github.io",
  githubBranch: "master",
  githubToken: "",
  quickPostsFolder: "Blog Post Ideas/Quick Posts",
  mediaBackend: "github",
  maxImageDimension: 1600,
  imageQuality: 0.82,
  saveQuickPostToVault: true,
  // Full-Post Local Publishing (Desktop Only)
  repoPath: "",
  nodePath: "node",
  previewPort: 8111,
  keepBranchOnPublish: false,
  pushPreviewBranch: true
};

/**
 * Dynamically load Node-only modules on desktop so Obsidian Mobile loads cleanly.
 * @returns {{ execFile: Function, path: object } | null}
 */
function loadDesktopModules() {
  if (!Platform.isDesktopApp) {
    return null;
  }
  const childProcessMod = require("child_process");
  const pathMod = require("path");
  return {
    execFile: childProcessMod.execFile,
    path: pathMod
  };
}

/**
 * Format today's local date as YYYY-MM-DD.
 * @returns {string}
 */
function getTodayDateString() {
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Build a URL-safe slug from text.
 * @param {string} input
 * @returns {string}
 */
function slugifyText(input) {
  return String(input || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['"\u2018\u2019\u201c\u201d]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Generate a sortable, collision-resistant slug for a quick post note.
 * @param {Date} dateObj
 * @param {string} title
 * @returns {string}
 */
function buildQuickPostSlug(dateObj, title) {
  const yyyy = String(dateObj.getUTCFullYear());
  const mm = String(dateObj.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dateObj.getUTCDate()).padStart(2, "0");
  const hh = String(dateObj.getUTCHours()).padStart(2, "0");
  const min = String(dateObj.getUTCMinutes()).padStart(2, "0");
  const sec = String(dateObj.getUTCSeconds()).padStart(2, "0");
  const stamp = `${yyyy}-${mm}-${dd}-${hh}${min}${sec}`;
  const titleSlug = slugifyText(title).slice(0, 48).replace(/-+$/g, "");
  if (titleSlug !== "") {
    return `${stamp}-${titleSlug}`;
  }
  return stamp;
}

/**
 * Sanitize an uploaded filename for safe web paths.
 * @param {string} rawName
 * @param {string} fallbackExt
 * @returns {string}
 */
function sanitizeFilename(rawName, fallbackExt) {
  const nameStr = String(rawName || "media").trim();
  const lastDot = nameStr.lastIndexOf(".");
  let base = nameStr;
  let ext = fallbackExt || "";
  if (lastDot > 0) {
    base = nameStr.slice(0, lastDot);
    ext = nameStr.slice(lastDot).toLowerCase();
  }
  const cleanBase = base
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const finalBase = cleanBase !== "" ? cleanBase : "media";
  return `${finalBase}${ext}`;
}

/**
 * Format a byte count for human-readable UI display.
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
 * Normalize tags from frontmatter into a comma-separated string for editing.
 * @param {unknown} rawTags
 * @returns {string}
 */
function formatTagsForInput(rawTags) {
  if (Array.isArray(rawTags)) {
    return rawTags
      .map((item) => String(item).trim().replace(/^#+/, ""))
      .filter((item) => {
        const lower = item.toLowerCase();
        return item.length > 0 && lower !== "posts" && lower !== "notes";
      })
      .join(", ");
  }
  if (typeof rawTags === "string") {
    return rawTags
      .split(",")
      .map((item) => item.trim().replace(/^#+/, ""))
      .filter((item) => {
        const lower = item.toLowerCase();
        return item.length > 0 && lower !== "posts" && lower !== "notes";
      })
      .join(", ");
  }
  return "general";
}

/**
 * Parse comma-separated tags from modal input into a deduplicated array.
 * @param {string} input
 * @param {boolean} allowEmpty
 * @returns {string[]}
 */
function parseTagsInput(input, allowEmpty) {
  const parts = String(input || "")
    .split(",")
    .map((item) => item.trim().replace(/^#+/, ""))
    .filter((item) => {
      const lower = item.toLowerCase();
      return item.length > 0 && lower !== "posts" && lower !== "notes";
    });

  const seen = new Set();
  const unique = [];
  for (const tag of parts) {
    const lower = tag.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(tag);
    }
  }

  if (unique.length === 0 && !allowEmpty) {
    return ["general"];
  }
  return unique;
}

/**
 * Classify a selected File into image, video, or audio.
 * @param {string} fileName
 * @param {string} mimeType
 * @returns {"image" | "video" | "audio" | null}
 */
function classifyMediaFile(fileName, mimeType) {
  const mime = String(mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) {
    return "image";
  }
  if (mime.startsWith("video/")) {
    return "video";
  }
  if (mime.startsWith("audio/")) {
    return "audio";
  }

  const lowerName = String(fileName || "").toLowerCase();
  if (/\.(png|jpe?g|gif|webp|avif|svg|heic|heif)$/.test(lowerName)) {
    return "image";
  }
  if (/\.(mp4|mov|webm|m4v|ogv)$/.test(lowerName)) {
    return "video";
  }
  if (/\.(mp3|m4a|wav|ogg|opus|aac|flac)$/.test(lowerName)) {
    return "audio";
  }
  return null;
}

/**
 * Guess a MIME type from filename when the browser omits File.type.
 * @param {string} fileName
 * @param {"image" | "video" | "audio"} mediaType
 * @returns {string}
 */
function inferMimeType(fileName, mediaType) {
  const lower = String(fileName || "").toLowerCase();
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    return "image/jpeg";
  }
  if (lower.endsWith(".png")) {
    return "image/png";
  }
  if (lower.endsWith(".webp")) {
    return "image/webp";
  }
  if (lower.endsWith(".gif")) {
    return "image/gif";
  }
  if (lower.endsWith(".svg")) {
    return "image/svg+xml";
  }
  if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) {
    return "video/mp4";
  }
  if (lower.endsWith(".webm")) {
    return "video/webm";
  }
  if (lower.endsWith(".mov")) {
    return "video/quicktime";
  }
  if (lower.endsWith(".mp3")) {
    return "audio/mpeg";
  }
  if (lower.endsWith(".m4a")) {
    return "audio/mp4";
  }
  if (lower.endsWith(".wav")) {
    return "audio/wav";
  }
  if (lower.endsWith(".ogg") || lower.endsWith(".opus")) {
    return "audio/ogg";
  }
  if (mediaType === "image") {
    return "image/jpeg";
  }
  if (mediaType === "video") {
    return "video/mp4";
  }
  return "audio/mpeg";
}

/**
 * Convert an ArrayBuffer to base64 using chunked string assembly so mobile WebViews do not overflow.
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 8192;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let binary = "";
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j]);
    }
    chunks.push(binary);
  }
  return btoa(chunks.join(""));
}

/**
 * Resize and compress a raster image file via canvas. Skips GIF and SVG.
 * @param {File} file
 * @param {number} maxDimension
 * @param {number} quality
 * @returns {Promise<{ fileName: string, mime: string, arrayBuffer: ArrayBuffer }>}
 */
async function compressImageFile(file, maxDimension, quality) {
  const originalMime = (file.type || inferMimeType(file.name, "image")).toLowerCase();
  const lowerName = String(file.name || "").toLowerCase();
  if (
    originalMime === "image/gif" ||
    originalMime === "image/svg+xml" ||
    lowerName.endsWith(".gif") ||
    lowerName.endsWith(".svg")
  ) {
    const rawBuffer = await file.arrayBuffer();
    return {
      fileName: sanitizeFilename(file.name, ""),
      mime: originalMime,
      arrayBuffer: rawBuffer
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => {
        resolve(el);
      };
      el.onerror = () => {
        reject(new Error("Could not decode image for compression."));
      };
      el.src = objectUrl;
    });

    const origW = img.naturalWidth || img.width;
    const origH = img.naturalHeight || img.height;
    let targetW = origW;
    let targetH = origH;

    if (origW > maxDimension || origH > maxDimension) {
      if (origW >= origH) {
        targetW = maxDimension;
        targetH = Math.max(1, Math.round((origH / origW) * maxDimension));
      } else {
        targetH = maxDimension;
        targetW = Math.max(1, Math.round((origW / origH) * maxDimension));
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      const rawBuffer = await file.arrayBuffer();
      return {
        fileName: sanitizeFilename(file.name, ".jpg"),
        mime: originalMime,
        arrayBuffer: rawBuffer
      };
    }

    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outputMime = "image/jpeg";
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) {
            resolve(result);
          } else {
            reject(new Error("Image compression failed."));
          }
        },
        outputMime,
        quality
      );
    });

    const compressedBuffer = await blob.arrayBuffer();
    const lastDot = file.name.lastIndexOf(".");
    const baseName = lastDot > 0 ? file.name.slice(0, lastDot) : file.name;
    const outName = sanitizeFilename(`${baseName}.jpg`, ".jpg");

    return {
      fileName: outName,
      mime: outputMime,
      arrayBuffer: compressedBuffer
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Storage adapter for committing media directly inside the GitHub repository.
 */
const GitHubRepoMediaAdapter = {
  id: "github",
  async prepareUpload({ slug, fileName, mime, mediaType, alt, arrayBuffer }) {
    if (mediaType !== "image" && arrayBuffer.byteLength > GITHUB_MEDIA_MAX_BYTES) {
      throw new Error(
        `File is ${formatBytes(arrayBuffer.byteLength)}, which exceeds the ${formatBytes(GITHUB_MEDIA_MAX_BYTES)} repo-local limit. Trim it or switch to Cloudflare R2 later.`
      );
    }

    const safeName = sanitizeFilename(fileName, "");
    const repoPath = `media/notes/${slug}/${safeName}`;
    const publicUrl = `/${repoPath}`;
    const base64Content = arrayBufferToBase64(arrayBuffer);

    return {
      repoPath,
      publicUrl,
      base64Content,
      mediaEntry: {
        type: mediaType,
        src: publicUrl,
        alt: String(alt || "").trim(),
        mime
      }
    };
  }
};

/**
 * Resolve the configured media storage adapter.
 * Add a CloudflareR2MediaAdapter here when R2 is introduced later.
 * @param {object} settings
 */
function getMediaAdapter(settings) {
  if (settings && settings.mediaBackend === "github") {
    return GitHubRepoMediaAdapter;
  }
  return GitHubRepoMediaAdapter;
}

/**
 * Build YAML frontmatter + Markdown content for a Quick Post note.
 * @param {object} payload
 * @returns {string}
 */
function buildQuickPostMarkdown(payload) {
  const lines = ["---"];
  if (payload.title && payload.title.trim() !== "") {
    lines.push(`title: ${formatYamlString(payload.title.trim())}`);
  }
  lines.push(`date: ${payload.isoDate}`);

  if (Array.isArray(payload.tags) && payload.tags.length > 0) {
    lines.push("tags:");
    for (const tag of payload.tags) {
      lines.push(`  - ${formatYamlString(tag)}`);
    }
  }

  if (Array.isArray(payload.mediaEntries) && payload.mediaEntries.length > 0) {
    lines.push("media:");
    for (const item of payload.mediaEntries) {
      lines.push(`  - type: ${formatYamlString(item.type)}`);
      lines.push(`    src: ${formatYamlString(item.src)}`);
      if (item.alt) {
        lines.push(`    alt: ${formatYamlString(item.alt)}`);
      }
      if (item.mime) {
        lines.push(`    mime: ${formatYamlString(item.mime)}`);
      }
    }
  }

  if (payload.publishedUrl) {
    lines.push(`published_url: ${formatYamlString(payload.publishedUrl)}`);
  }

  lines.push("---");

  const body = String(payload.body || "").trim();
  if (body !== "") {
    return `${lines.join("\n")}\n\n${body}\n`;
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Make an authenticated GitHub REST API request via Obsidian's cross-platform requestUrl.
 * @param {string} url
 * @param {string} method
 * @param {string} token
 * @param {object | undefined} bodyObj
 */
async function githubApiRequest(url, method, token, bodyObj) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
  };

  const options = {
    url,
    method,
    headers,
    throw: false
  };

  if (bodyObj !== undefined) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(bodyObj);
  }

  const response = await requestUrl(options);
  if (response.status >= 200 && response.status < 300) {
    return response.json;
  }

  let detail = "";
  if (response.json && response.json.message) {
    detail = response.json.message;
  } else if (response.text) {
    detail = response.text.slice(0, 200);
  }

  if (response.status === 401) {
    throw new Error("GitHub authentication failed (401). Check your fine-grained PAT in plugin settings.");
  }
  if (response.status === 403) {
    throw new Error(`GitHub denied permission (403). Ensure the PAT has Contents: Read and write. ${detail}`);
  }
  if (response.status === 404) {
    throw new Error(`GitHub resource not found (404). Verify repo owner, repo name, and branch. ${detail}`);
  }
  throw new Error(`GitHub API error (${response.status}): ${detail || "Unknown error"}`);
}

/**
 * Commit a Quick Post note and optional media file atomically using the GitHub Git Data API.
 * @param {object} params
 */
async function publishQuickPostToGitHub(params) {
  const owner = String(params.owner || "").trim();
  const repo = String(params.repo || "").trim();
  const branch = String(params.branch || "master").trim();
  const token = String(params.token || "").trim();

  if (owner === "" || repo === "" || branch === "") {
    throw new Error("GitHub owner, repository, and branch are required in settings.");
  }
  if (token === "") {
    throw new Error("GitHub token (fine-grained PAT) is not configured in plugin settings.");
  }

  const repoBase = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const encodedBranch = encodeURIComponent(branch);

  const refData = await githubApiRequest(
    `${repoBase}/git/ref/heads/${encodedBranch}`,
    "GET",
    token
  );
  const headSha = refData.object.sha;

  const commitData = await githubApiRequest(
    `${repoBase}/git/commits/${headSha}`,
    "GET",
    token
  );
  const baseTreeSha = commitData.tree.sha;

  const treeEntries = [];

  if (params.mediaUpload && params.mediaUpload.repoPath && params.mediaUpload.base64Content) {
    const mediaBlob = await githubApiRequest(`${repoBase}/git/blobs`, "POST", token, {
      content: params.mediaUpload.base64Content,
      encoding: "base64"
    });
    treeEntries.push({
      path: params.mediaUpload.repoPath,
      mode: "100644",
      type: "blob",
      sha: mediaBlob.sha
    });
  }

  const noteRepoPath = `notes/${params.slug}.md`;
  const noteBlob = await githubApiRequest(`${repoBase}/git/blobs`, "POST", token, {
    content: params.markdownContent,
    encoding: "utf-8"
  });
  treeEntries.push({
    path: noteRepoPath,
    mode: "100644",
    type: "blob",
    sha: noteBlob.sha
  });

  const newTree = await githubApiRequest(`${repoBase}/git/trees`, "POST", token, {
    base_tree: baseTreeSha,
    tree: treeEntries
  });

  const commitMessage = params.commitMessage || `Quick post: ${params.slug}`;
  const newCommit = await githubApiRequest(`${repoBase}/git/commits`, "POST", token, {
    message: commitMessage,
    tree: newTree.sha,
    parents: [headSha]
  });

  await githubApiRequest(`${repoBase}/git/refs/heads/${encodedBranch}`, "PATCH", token, {
    sha: newCommit.sha,
    force: false
  });

  return {
    noteRepoPath,
    commitSha: newCommit.sha,
    commitUrl: `https://github.com/${owner}/${repo}/commit/${newCommit.sha}`,
    actionsUrl: `https://github.com/${owner}/${repo}/actions`,
    publishedUrl: `${SITE_BASE_URL}/notes/${params.slug}/`
  };
}

/**
 * Save a local copy of the quick post inside the Obsidian vault using the mobile-safe Vault API.
 * @param {import("obsidian").App} app
 * @param {string} folderPath
 * @param {string} slug
 * @param {string} content
 * @returns {Promise<string>}
 */
async function saveQuickPostCopyToVault(app, folderPath, slug, content) {
  const cleanFolder = String(folderPath || "Blog Post Ideas/Quick Posts")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");

  if (cleanFolder !== "") {
    const segments = cleanFolder.split("/");
    let current = "";
    for (const seg of segments) {
      current = current === "" ? seg : `${current}/${seg}`;
      const existing = app.vault.getAbstractFileByPath(current);
      if (!existing) {
        await app.vault.createFolder(current);
      }
    }
  }

  const filePath = cleanFolder !== "" ? `${cleanFolder}/${slug}.md` : `${slug}.md`;
  const existingFile = app.vault.getAbstractFileByPath(filePath);
  if (existingFile instanceof TFile) {
    await app.vault.modify(existingFile, content);
    return filePath;
  }
  await app.vault.create(filePath, content);
  return filePath;
}

class QuickPostModal extends Modal {
  /**
   * @param {import("obsidian").App} app
   * @param {EleventyPublisherPlugin} plugin
   * @param {{ body?: string, title?: string, tagsText?: string }} [initialValues]
   */
  constructor(app, plugin, initialValues = {}) {
    super(app);
    this.plugin = plugin;
    this.isRunning = false;
    this.selectedFile = null;
    this.selectedMediaType = null;
    this.previewObjectUrl = null;
    this.activeFieldEl = null;
    this.scrollTimers = [];
    this.kbCleanup = null;
    this.formState = {
      body: typeof initialValues.body === "string" ? initialValues.body : "",
      title: typeof initialValues.title === "string" ? initialValues.title : "",
      tagsText: typeof initialValues.tagsText === "string" ? initialValues.tagsText : "",
      altText: "",
      compressImage: true,
      saveToVault: Boolean(plugin.settings.saveQuickPostToVault)
    };
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass("eleventy-publisher-modal");
    modalEl.addClass("eleventy-quick-post-modal");

    contentEl.createEl("h2", { text: "Quick Post to robertmaxrees.com" });
    contentEl.createEl("p", {
      text: "Publishes a note directly to /notes/ (and /posts/) via GitHub API.",
      cls: "eleventy-publisher-subtitle"
    });

    const formEl = contentEl.createDiv({ cls: "eleventy-publisher-form" });

    const bodyWrap = formEl.createDiv({ cls: "eleventy-qp-field" });
    bodyWrap.createEl("label", { text: "Note body (Markdown)", cls: "eleventy-qp-label" });
    this.bodyInput = bodyWrap.createEl("textarea", {
      cls: "eleventy-qp-textarea",
      attr: {
        rows: "5",
        placeholder: "What are you working on, listening to, or pouring right now?"
      }
    });
    this.bodyInput.value = this.formState.body;
    this.bodyInput.addEventListener("input", () => {
      this.formState.body = this.bodyInput.value;
    });

    new Setting(formEl)
      .setName("Title (optional)")
      .setDesc("Leave blank to use the timestamp as the heading.")
      .addText((text) => {
        text.inputEl.addClass("eleventy-publisher-input-wide");
        text
          .setPlaceholder("Optional title")
          .setValue(this.formState.title)
          .onChange((val) => {
            this.formState.title = val;
          });
      });

    new Setting(formEl)
      .setName("Tags (optional)")
      .setDesc("Comma-separated tags (e.g. whiskey, music, dev).")
      .addText((text) => {
        text.inputEl.addClass("eleventy-publisher-input-wide");
        text
          .setPlaceholder("general")
          .setValue(this.formState.tagsText)
          .onChange((val) => {
            this.formState.tagsText = val;
          });
      });

    const mediaWrap = formEl.createDiv({ cls: "eleventy-qp-media-box" });
    const mediaHeader = mediaWrap.createDiv({ cls: "eleventy-qp-media-header" });
    mediaHeader.createEl("span", {
      text: "Attachment (photo, video, or audio)",
      cls: "eleventy-qp-label"
    });

    const mediaControls = mediaWrap.createDiv({ cls: "eleventy-qp-media-controls" });
    this.fileInput = mediaControls.createEl("input", {
      cls: "eleventy-qp-file-input",
      attr: {
        type: "file",
        accept: "image/*,video/*,audio/*"
      }
    });
    this.fileInput.addEventListener("change", () => {
      this.handleFileSelection();
    });

    this.removeMediaBtn = mediaControls.createEl("button", {
      text: "Remove",
      cls: "eleventy-qp-remove-btn is-hidden"
    });
    this.removeMediaBtn.addEventListener("click", () => {
      this.clearSelectedMedia();
    });

    this.mediaPreviewEl = mediaWrap.createDiv({ cls: "eleventy-qp-media-preview is-hidden" });
    this.mediaWarningEl = mediaWrap.createDiv({ cls: "eleventy-publisher-draft-banner is-hidden" });

    this.imageOptionsEl = mediaWrap.createDiv({ cls: "eleventy-qp-image-options is-hidden" });
    new Setting(this.imageOptionsEl)
      .setName("Alt text")
      .setDesc("Short description for accessibility and previews.")
      .addText((text) => {
        text.inputEl.addClass("eleventy-publisher-input-wide");
        text.setPlaceholder("Describe the photo").onChange((val) => {
          this.formState.altText = val;
        });
      });

    new Setting(this.imageOptionsEl)
      .setName("Compress image")
      .setDesc(
        `Resize to max ${this.plugin.settings.maxImageDimension}px JPEG (keeps repo lean).`
      )
      .addToggle((toggle) => {
        toggle.setValue(this.formState.compressImage).onChange((val) => {
          this.formState.compressImage = val;
        });
      });

    new Setting(formEl)
      .setName("Save copy to vault")
      .setDesc(`Writes a local note inside "${this.plugin.settings.quickPostsFolder}".`)
      .addToggle((toggle) => {
        toggle.setValue(this.formState.saveToVault).onChange((val) => {
          this.formState.saveToVault = val;
        });
      });

    const actionsEl = contentEl.createDiv({ cls: "eleventy-publisher-actions" });
    this.publishBtn = actionsEl.createEl("button", {
      text: "Publish Quick Post",
      cls: "mod-cta"
    });
    this.publishBtn.addEventListener("click", () => {
      void this.publish();
    });

    this.outputWrapEl = contentEl.createDiv({
      cls: "eleventy-publisher-output-wrap is-hidden"
    });
    this.logEl = this.outputWrapEl.createEl("pre", { cls: "eleventy-publisher-log" });
    this.linksEl = this.outputWrapEl.createDiv({ cls: "eleventy-publisher-links" });

    this.setupMobileKeyboardHandling();

    window.setTimeout(() => {
      if (this.bodyInput) {
        this.bodyInput.focus();
      }
    }, 50);
  }

  setupMobileKeyboardHandling() {
    const isMobileViewport = () =>
      document.body.classList.contains("is-mobile") ||
      (typeof window.matchMedia === "function" &&
        window.matchMedia("(max-width: 600px)").matches);

    const isEditableTarget = (el) => {
      if (!el || !(el instanceof HTMLElement)) {
        return false;
      }
      const tag = el.tagName;
      if (tag === "TEXTAREA" || tag === "SELECT") {
        return true;
      }
      if (tag === "INPUT") {
        const type = (el.getAttribute("type") || "text").toLowerCase();
        return !["file", "checkbox", "radio", "button", "submit", "reset"].includes(type);
      }
      return false;
    };

    const clearScrollTimers = () => {
      while (this.scrollTimers.length > 0) {
        window.clearTimeout(this.scrollTimers.pop());
      }
    };

    const scrollTargetIntoView = (target) => {
      if (!target || !this.contentEl.contains(target)) {
        return;
      }
      const scrollEl =
        target.closest(".setting-item") || target.closest(".eleventy-qp-field") || target;
      try {
        scrollEl.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        scrollEl.scrollIntoView();
      }
    };

    const scheduleScroll = (target) => {
      clearScrollTimers();
      for (const delay of [80, 260, 450]) {
        const id = window.setTimeout(() => {
          if (this.activeFieldEl === target) {
            scrollTargetIntoView(target);
          }
        }, delay);
        this.scrollTimers.push(id);
      }
    };

    const updateViewportMetrics = () => {
      if (!this.modalEl || !this.containerEl) {
        return;
      }
      if (!isMobileViewport()) {
        this.modalEl.removeClass("is-mobile-kb-open");
        this.containerEl.removeClass("eleventy-qp-kb-container");
        this.modalEl.style.removeProperty("--eleventy-qp-max-height");
        this.modalEl.style.removeProperty("--eleventy-qp-kb-padding");
        return;
      }

      const vv = window.visualViewport;
      const hasFocusedInput = Boolean(
        this.activeFieldEl && this.contentEl.contains(this.activeFieldEl)
      );

      let vvShrunk = false;
      if (vv) {
        const diff = window.innerHeight - vv.height;
        vvShrunk = diff > 80;
        if (vvShrunk || hasFocusedInput) {
          const maxH = Math.max(200, Math.floor(vv.height - 24));
          this.modalEl.style.setProperty("--eleventy-qp-max-height", `${maxH}px`);
        } else {
          this.modalEl.style.removeProperty("--eleventy-qp-max-height");
        }
      }

      if (hasFocusedInput || vvShrunk) {
        this.modalEl.addClass("is-mobile-kb-open");
        this.containerEl.addClass("eleventy-qp-kb-container");
        // When visualViewport already shrinks above the keyboard, only a small buffer is needed.
        // Otherwise, reserve extra scroll slack so lower fields can still be scrolled into view.
        this.modalEl.style.setProperty(
          "--eleventy-qp-kb-padding",
          vvShrunk ? "24px" : "40vh"
        );
      } else {
        this.modalEl.removeClass("is-mobile-kb-open");
        this.containerEl.removeClass("eleventy-qp-kb-container");
        this.modalEl.style.removeProperty("--eleventy-qp-kb-padding");
      }
    };

    const onFocusIn = (evt) => {
      if (!isEditableTarget(evt.target)) {
        return;
      }
      this.activeFieldEl = evt.target;
      updateViewportMetrics();
      if (isMobileViewport()) {
        scheduleScroll(evt.target);
      }
    };

    const onFocusOut = () => {
      window.setTimeout(() => {
        const focused = document.activeElement;
        if (!focused || !this.contentEl.contains(focused) || !isEditableTarget(focused)) {
          this.activeFieldEl = null;
          clearScrollTimers();
          updateViewportMetrics();
        }
      }, 120);
    };

    const onViewportChange = () => {
      updateViewportMetrics();
      if (isMobileViewport() && this.activeFieldEl) {
        scrollTargetIntoView(this.activeFieldEl);
      }
    };

    this.contentEl.addEventListener("focusin", onFocusIn);
    this.contentEl.addEventListener("focusout", onFocusOut);
    window.addEventListener("resize", onViewportChange);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", onViewportChange);
      window.visualViewport.addEventListener("scroll", onViewportChange);
    }

    updateViewportMetrics();

    this.kbCleanup = () => {
      clearScrollTimers();
      this.activeFieldEl = null;
      this.contentEl.removeEventListener("focusin", onFocusIn);
      this.contentEl.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("resize", onViewportChange);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener("resize", onViewportChange);
        window.visualViewport.removeEventListener("scroll", onViewportChange);
      }
      if (this.modalEl) {
        this.modalEl.removeClass("is-mobile-kb-open");
        this.modalEl.style.removeProperty("--eleventy-qp-max-height");
        this.modalEl.style.removeProperty("--eleventy-qp-kb-padding");
      }
      if (this.containerEl) {
        this.containerEl.removeClass("eleventy-qp-kb-container");
      }
    };
  }

  handleFileSelection() {
    this.revokePreviewUrl();
    const files = this.fileInput ? this.fileInput.files : null;
    if (!files || files.length === 0) {
      this.clearSelectedMedia();
      return;
    }

    const file = files[0];
    const mediaType = classifyMediaFile(file.name, file.type);
    if (!mediaType) {
      this.clearSelectedMedia();
      this.renderOutput(
        `Unsupported file type for "${file.name}". Pick an image, video, or audio file.`,
        "error",
        []
      );
      return;
    }

    this.selectedFile = file;
    this.selectedMediaType = mediaType;
    this.removeMediaBtn.removeClass("is-hidden");
    this.mediaPreviewEl.empty();
    this.mediaPreviewEl.removeClass("is-hidden");
    this.mediaWarningEl.addClass("is-hidden");

    if (mediaType === "image") {
      this.previewObjectUrl = URL.createObjectURL(file);
      const thumb = this.mediaPreviewEl.createEl("img", {
        cls: "eleventy-qp-thumb",
        attr: { src: this.previewObjectUrl, alt: file.name }
      });
      thumb.setAttr("decoding", "async");
      this.imageOptionsEl.removeClass("is-hidden");
    } else {
      this.imageOptionsEl.addClass("is-hidden");
      if (file.size > GITHUB_MEDIA_MAX_BYTES) {
        this.mediaWarningEl.setText(
          `Warning: ${formatBytes(file.size)} exceeds the ${formatBytes(GITHUB_MEDIA_MAX_BYTES)} GitHub repo limit and will be blocked on publish.`
        );
        this.mediaWarningEl.removeClass("is-hidden");
      } else if (file.size > GITHUB_MEDIA_WARN_BYTES) {
        this.mediaWarningEl.setText(
          `Heads up: ${formatBytes(file.size)} is large for a Git repo. Short clips work best until R2 is enabled.`
        );
        this.mediaWarningEl.removeClass("is-hidden");
      }
    }

    this.mediaPreviewEl.createDiv({
      cls: "eleventy-qp-file-meta",
      text: `${mediaType.toUpperCase()} - ${file.name} (${formatBytes(file.size)})`
    });
  }

  clearSelectedMedia() {
    this.revokePreviewUrl();
    this.selectedFile = null;
    this.selectedMediaType = null;
    if (this.fileInput) {
      this.fileInput.value = "";
    }
    if (this.mediaPreviewEl) {
      this.mediaPreviewEl.empty();
      this.mediaPreviewEl.addClass("is-hidden");
    }
    if (this.removeMediaBtn) {
      this.removeMediaBtn.addClass("is-hidden");
    }
    if (this.imageOptionsEl) {
      this.imageOptionsEl.addClass("is-hidden");
    }
    if (this.mediaWarningEl) {
      this.mediaWarningEl.addClass("is-hidden");
    }
  }

  revokePreviewUrl() {
    if (this.previewObjectUrl) {
      URL.revokeObjectURL(this.previewObjectUrl);
      this.previewObjectUrl = null;
    }
  }

  renderOutput(text, status, links) {
    this.outputWrapEl.removeClass("is-hidden");
    this.logEl.removeClass("is-error", "is-success");
    if (status === "error") {
      this.logEl.addClass("is-error");
    } else if (status === "success") {
      this.logEl.addClass("is-success");
    }
    this.logEl.setText(text);

    this.linksEl.empty();
    for (const link of links) {
      const anchor = this.linksEl.createEl("a", {
        text: link.label,
        href: link.url
      });
      anchor.setAttr("target", "_blank");
      anchor.setAttr("rel", "noopener noreferrer");
    }
  }

  async publish() {
    if (this.isRunning) {
      return;
    }

    const body = this.formState.body.trim();
    const title = this.formState.title.trim();
    const tags = parseTagsInput(this.formState.tagsText, true);

    if (body === "" && !this.selectedFile) {
      this.renderOutput("Write a short note or attach a media file first.", "error", []);
      return;
    }

    if (!this.plugin.settings.githubToken || this.plugin.settings.githubToken.trim() === "") {
      this.renderOutput(
        "GitHub fine-grained PAT is missing. Open Settings -> Eleventy Publisher and paste your token.",
        "error",
        []
      );
      return;
    }

    this.isRunning = true;
    this.publishBtn.disabled = true;

    try {
      const now = new Date();
      const isoDate = now.toISOString().replace(/\.\d{3}Z$/, "Z");
      const slug = buildQuickPostSlug(now, title);
      let mediaUpload = null;
      const mediaEntries = [];

      if (this.selectedFile && this.selectedMediaType) {
        this.renderOutput("Preparing media attachment...", "running", []);
        let fileName = this.selectedFile.name;
        let mime = this.selectedFile.type || inferMimeType(fileName, this.selectedMediaType);
        let arrayBuffer;

        if (this.selectedMediaType === "image" && this.formState.compressImage) {
          const maxDim = Number(this.plugin.settings.maxImageDimension) || 1600;
          const quality = Number(this.plugin.settings.imageQuality) || 0.82;
          const compressed = await compressImageFile(this.selectedFile, maxDim, quality);
          fileName = compressed.fileName;
          mime = compressed.mime;
          arrayBuffer = compressed.arrayBuffer;
        } else {
          arrayBuffer = await this.selectedFile.arrayBuffer();
        }

        const adapter = getMediaAdapter(this.plugin.settings);
        mediaUpload = await adapter.prepareUpload({
          slug,
          fileName,
          mime,
          mediaType: this.selectedMediaType,
          alt: this.formState.altText,
          arrayBuffer
        });
        mediaEntries.push(mediaUpload.mediaEntry);
      }

      const publishedUrl = `${SITE_BASE_URL}/notes/${slug}/`;
      const siteMarkdown = buildQuickPostMarkdown({
        title,
        isoDate,
        tags,
        mediaEntries,
        body
      });

      this.renderOutput("Committing note to GitHub...", "running", []);
      const result = await publishQuickPostToGitHub({
        owner: this.plugin.settings.githubOwner,
        repo: this.plugin.settings.githubRepo,
        branch: this.plugin.settings.githubBranch,
        token: this.plugin.settings.githubToken,
        slug,
        markdownContent: siteMarkdown,
        mediaUpload,
        commitMessage: title !== "" ? `Quick post: ${title}` : `Quick post: ${slug}`
      });

      const lines = [
        "Quick post published to GitHub!",
        `Repo file: ${result.noteRepoPath}`
      ];
      if (mediaUpload && mediaUpload.repoPath) {
        lines.push(`Media file: ${mediaUpload.repoPath}`);
      }

      if (this.formState.saveToVault) {
        try {
          const vaultMarkdown = buildQuickPostMarkdown({
            title,
            isoDate,
            tags,
            mediaEntries,
            publishedUrl,
            body
          });
          const savedPath = await saveQuickPostCopyToVault(
            this.app,
            this.plugin.settings.quickPostsFolder,
            slug,
            vaultMarkdown
          );
          lines.push(`Vault copy: ${savedPath}`);
        } catch (vaultErr) {
          const vaultMsg = vaultErr instanceof Error ? vaultErr.message : String(vaultErr);
          lines.push(`Vault copy skipped: ${vaultMsg}`);
        }
      }

      lines.push("GitHub Actions will deploy the live page shortly.");

      this.renderOutput(lines.join("\n"), "success", [
        { label: "Open live note URL (after deploy)", url: result.publishedUrl },
        { label: "View commit on GitHub", url: result.commitUrl },
        { label: "View GitHub Actions deploy", url: result.actionsUrl }
      ]);

      new Notice("Quick post committed to GitHub!", 6000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.renderOutput(msg, "error", []);
      new Notice(`Quick post failed: ${msg}`, 7000);
    } finally {
      this.isRunning = false;
      this.publishBtn.disabled = false;
    }
  }

  onClose() {
    if (typeof this.kbCleanup === "function") {
      this.kbCleanup();
      this.kbCleanup = null;
    }
    this.revokePreviewUrl();
    this.contentEl.empty();
  }
}

const VALID_STATUSES = ["published", "draft", "idea", "other"];

/**
 * Resolve a standardized post status from note frontmatter, falling back to legacy flags.
 * @param {Record<string, unknown>} fm
 * @returns {"published" | "draft" | "idea" | "other"}
 */
function resolveInitialStatus(fm) {
  if (typeof fm.status === "string") {
    const normalized = fm.status.trim().toLowerCase();
    if (VALID_STATUSES.includes(normalized)) {
      return normalized;
    }
  }
  if (fm.published === true) {
    return "published";
  }
  if (fm.draft === true) {
    return "draft";
  }
  return "draft";
}

class EleventyPublishModal extends Modal {
  /**
   * @param {import("obsidian").App} app
   * @param {EleventyPublisherPlugin} plugin
   * @param {import("obsidian").TFile} file
   */
  constructor(app, plugin, file) {
    super(app);
    this.plugin = plugin;
    this.file = file;
    this.isRunning = false;

    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache && cache.frontmatter ? cache.frontmatter : {};

    this.formState = {
      title: typeof fm.title === "string" && fm.title.trim() !== "" ? fm.title.trim() : file.basename,
      description: typeof fm.description === "string" ? fm.description.trim() : "",
      date:
        typeof fm.date === "string" && fm.date.trim() !== ""
          ? fm.date.trim().slice(0, 10)
          : getTodayDateString(),
      tagsText: formatTagsForInput(fm.tags),
      slug: typeof fm.slug === "string" ? fm.slug.trim() : "",
      status: resolveInitialStatus(fm)
    };
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass("eleventy-publisher-modal");

    contentEl.createEl("h2", { text: "Publish to robertmaxrees.com" });
    contentEl.createEl("p", {
      text: `Note: ${this.file.path}`,
      cls: "eleventy-publisher-subtitle"
    });

    this.draftBannerEl = contentEl.createDiv({
      cls: "eleventy-publisher-draft-banner",
      text: "Status is draft/idea. Change Status to published or other to enable Publish (Preview and Dry Run still work)."
    });

    const formEl = contentEl.createDiv({ cls: "eleventy-publisher-form" });

    new Setting(formEl)
      .setName("Title")
      .setDesc("Required post heading and default slug source.")
      .addText((text) => {
        text.inputEl.addClass("eleventy-publisher-input-wide");
        text.setValue(this.formState.title).onChange((val) => {
          this.formState.title = val;
        });
      });

    new Setting(formEl)
      .setName("Description")
      .setDesc("Required short summary for post metadata and RSS.")
      .addTextArea((text) => {
        text.inputEl.addClass("eleventy-publisher-input-wide");
        text.inputEl.rows = 2;
        text.setValue(this.formState.description).onChange((val) => {
          this.formState.description = val;
        });
      });

    new Setting(formEl)
      .setName("Date")
      .setDesc("Publish date in YYYY-MM-DD format.")
      .addText((text) => {
        text.setPlaceholder("YYYY-MM-DD");
        text.setValue(this.formState.date).onChange((val) => {
          this.formState.date = val;
        });
      });

    new Setting(formEl)
      .setName("Tags")
      .setDesc("Comma-separated tags (posts is added automatically).")
      .addText((text) => {
        text.inputEl.addClass("eleventy-publisher-input-wide");
        text.setValue(this.formState.tagsText).onChange((val) => {
          this.formState.tagsText = val;
        });
      });

    new Setting(formEl)
      .setName("Slug (optional)")
      .setDesc("Leave blank to auto-generate from Title.")
      .addText((text) => {
        text.setPlaceholder("auto-from-title");
        text.setValue(this.formState.slug).onChange((val) => {
          this.formState.slug = val;
        });
      });

    new Setting(formEl)
      .setName("Status")
      .setDesc("Post lifecycle stage. Draft and idea prevent accidental live publishing.")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("draft", "Draft")
          .addOption("idea", "Idea")
          .addOption("published", "Published")
          .addOption("other", "Other")
          .setValue(this.formState.status)
          .onChange((val) => {
            this.formState.status = val;
            this.refreshControls();
          });
      });

    const actionsEl = contentEl.createDiv({ cls: "eleventy-publisher-actions" });

    this.dryRunBtn = actionsEl.createEl("button", { text: "Dry Run" });
    this.dryRunBtn.addEventListener("click", () => {
      void this.runAction("preview", true);
    });

    this.previewBtn = actionsEl.createEl("button", { text: "Preview (Local Eleventy)" });
    this.previewBtn.addEventListener("click", () => {
      void this.runAction("preview", false);
    });

    this.publishBtn = actionsEl.createEl("button", {
      text: "Publish (Merge to master)",
      cls: "mod-cta"
    });
    this.publishBtn.addEventListener("click", () => {
      void this.runAction("publish", false);
    });

    this.outputWrapEl = contentEl.createDiv({
      cls: "eleventy-publisher-output-wrap is-hidden"
    });
    this.logEl = this.outputWrapEl.createEl("pre", { cls: "eleventy-publisher-log" });
    this.linksEl = this.outputWrapEl.createDiv({ cls: "eleventy-publisher-links" });

    this.refreshControls();
  }

  refreshControls() {
    const isBlockedStatus = this.formState.status === "draft" || this.formState.status === "idea";

    if (isBlockedStatus) {
      this.draftBannerEl.setText(
        `Status is "${this.formState.status}". Change Status to "published" or "other" to enable Publish (Preview and Dry Run still work).`
      );
      this.draftBannerEl.removeClass("is-hidden");
    } else {
      this.draftBannerEl.addClass("is-hidden");
    }

    this.dryRunBtn.disabled = this.isRunning;
    this.previewBtn.disabled = this.isRunning;
    this.publishBtn.disabled = this.isRunning || isBlockedStatus;
  }

  /**
   * Persist modal metadata edits back into the active note's frontmatter.
   */
  async saveFrontmatterToNote() {
    const activeView = this.app.workspace.activeLeaf ? this.app.workspace.activeLeaf.view : null;
    if (activeView && typeof activeView.save === "function") {
      await activeView.save();
    }

    const title = this.formState.title.trim();
    const description = this.formState.description.trim();
    const date = this.formState.date.trim() || getTodayDateString();
    const tags = parseTagsInput(this.formState.tagsText, false);
    const slug = this.formState.slug.trim();
    const status = VALID_STATUSES.includes(this.formState.status) ? this.formState.status : "draft";

    await this.app.fileManager.processFrontMatter(this.file, (fm) => {
      fm.title = title;
      fm.description = description;
      fm.date = date;
      fm.tags = tags;
      fm.status = status;
      delete fm.draft;
      delete fm.published;
      if (slug !== "") {
        fm.slug = slug;
      } else {
        delete fm.slug;
      }
    });
  }

  /**
   * Render command status and clickable links inside the modal.
   * @param {string} text
   * @param {"running" | "success" | "error"} status
   * @param {Array<{ label: string, url: string }>} links
   */
  renderOutput(text, status, links) {
    this.outputWrapEl.removeClass("is-hidden");
    this.logEl.removeClass("is-error", "is-success");
    if (status === "error") {
      this.logEl.addClass("is-error");
    } else if (status === "success") {
      this.logEl.addClass("is-success");
    }
    this.logEl.setText(text);

    this.linksEl.empty();
    for (const link of links) {
      const anchor = this.linksEl.createEl("a", {
        text: link.label,
        href: link.url
      });
      anchor.setAttr("target", "_blank");
      anchor.setAttr("rel", "noopener noreferrer");
    }
  }

  /**
   * Save frontmatter and invoke scripts/publish-from-obsidian.mjs.
   * @param {"preview" | "publish"} mode
   * @param {boolean} dryRun
   */
  async runAction(mode, dryRun) {
    if (this.isRunning) {
      return;
    }

    const desktopMods = loadDesktopModules();
    if (!desktopMods) {
      this.renderOutput(
        "Full-post local publishing requires Obsidian Desktop. Use Quick Post on mobile.",
        "error",
        []
      );
      return;
    }

    if (this.formState.title.trim() === "") {
      this.renderOutput("Title is required before running.", "error", []);
      return;
    }

    if (this.formState.description.trim() === "") {
      this.renderOutput("Description is required before running.", "error", []);
      return;
    }

    const repoPath = (this.plugin.settings.repoPath || "").trim();
    if (repoPath === "") {
      this.renderOutput("Repo path is not configured in plugin settings.", "error", []);
      return;
    }

    const adapter = this.app.vault.adapter;
    if (typeof adapter.getBasePath !== "function") {
      this.renderOutput("Desktop FileSystemAdapter is required to resolve note paths.", "error", []);
      return;
    }

    this.isRunning = true;
    this.refreshControls();

    const actionLabel = dryRun ? "dry-run" : mode;
    this.renderOutput(`Saving frontmatter and running ${actionLabel}...`, "running", []);

    try {
      await this.saveFrontmatterToNote();

      const vaultBasePath = adapter.getBasePath();
      const noteAbsPath = desktopMods.path.join(vaultBasePath, this.file.path);
      const scriptPath = desktopMods.path.join(repoPath, "scripts", "publish-from-obsidian.mjs");
      const nodeBin = (this.plugin.settings.nodePath || "node").trim() || "node";
      const previewPort = Number(this.plugin.settings.previewPort) || 8111;

      const args = [
        scriptPath,
        "--file",
        noteAbsPath,
        "--mode",
        mode,
        "--repo",
        repoPath,
        "--vault",
        vaultBasePath,
        "--port",
        String(previewPort),
        "--json"
      ];

      if (dryRun) {
        args.push("--dry-run");
      }
      if (mode === "preview" && !dryRun && !this.plugin.settings.pushPreviewBranch) {
        args.push("--no-push");
      }
      if (mode === "publish" && this.plugin.settings.keepBranchOnPublish) {
        args.push("--keep-branch");
      }

      const result = await new Promise((resolve) => {
        desktopMods.execFile(
          nodeBin,
          args,
          {
            cwd: repoPath,
            windowsHide: true,
            maxBuffer: 4 * 1024 * 1024
          },
          (error, stdout, stderr) => {
            resolve({ error, stdout: String(stdout || ""), stderr: String(stderr || "") });
          }
        );
      });

      const trimmedOut = result.stdout.trim();
      let parsed = null;
      if (trimmedOut !== "") {
        try {
          parsed = JSON.parse(trimmedOut);
        } catch {
          parsed = null;
        }
      }

      if (result.error || !parsed || !parsed.ok) {
        const errMsg =
          (parsed && parsed.error) ||
          result.stderr.trim() ||
          trimmedOut ||
          (result.error ? result.error.message : "Unknown error.");
        this.renderOutput(errMsg, "error", []);
        new Notice(`Eleventy Publisher failed: ${errMsg}`, 7000);
        return;
      }

      const lines = [parsed.message];
      if (parsed.postPath) {
        lines.push(`Post file: ${parsed.postPath}`);
      }
      if (parsed.branch) {
        lines.push(`Branch: ${parsed.branch}`);
      }
      if (Array.isArray(parsed.copiedImages) && parsed.copiedImages.length > 0) {
        lines.push(`Images (${parsed.copiedImages.length}): ${parsed.copiedImages.join(", ")}`);
      }
      if (Array.isArray(parsed.warnings) && parsed.warnings.length > 0) {
        lines.push(`Warnings: ${parsed.warnings.join(" | ")}`);
      }
      if (parsed.dryRun && parsed.previewFrontmatter) {
        lines.push("");
        lines.push(parsed.previewFrontmatter);
      }

      const links = [];
      if (parsed.previewUrl && !parsed.dryRun && mode === "preview") {
        links.push({ label: `Open local preview (localhost:${previewPort})`, url: parsed.previewUrl });
      }
      if (parsed.compareUrl && !parsed.dryRun) {
        links.push({ label: "View branch diff on GitHub", url: parsed.compareUrl });
      }
      if (parsed.publishedUrl && !parsed.dryRun) {
        links.push({ label: "Open live post URL", url: parsed.publishedUrl });
      }
      if (parsed.actionsUrl && !parsed.dryRun && mode === "publish") {
        links.push({ label: "View GitHub Actions deploy", url: parsed.actionsUrl });
      }

      this.renderOutput(lines.join("\n"), "success", links);
      new Notice(parsed.message, 6000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.renderOutput(msg, "error", []);
      new Notice(`Eleventy Publisher error: ${msg}`, 7000);
    } finally {
      this.isRunning = false;
      this.refreshControls();
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

class EleventyPublisherSettingTab extends PluginSettingTab {
  /**
   * @param {import("obsidian").App} app
   * @param {EleventyPublisherPlugin} plugin
   */
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Quick Posts (Mobile & Desktop)" });

    new Setting(containerEl)
      .setName("GitHub repository owner")
      .setDesc("GitHub username or org owning the site repo.")
      .addText((text) => {
        text
          .setPlaceholder("robertmaxrees")
          .setValue(this.plugin.settings.githubOwner)
          .onChange(async (val) => {
            this.plugin.settings.githubOwner = val.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("GitHub repository name")
      .setDesc("Target repository for Quick Post commits.")
      .addText((text) => {
        text
          .setPlaceholder("robertmaxrees.github.io")
          .setValue(this.plugin.settings.githubRepo)
          .onChange(async (val) => {
            this.plugin.settings.githubRepo = val.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("GitHub branch")
      .setDesc("Branch that triggers GitHub Pages deploy (usually master).")
      .addText((text) => {
        text
          .setPlaceholder("master")
          .setValue(this.plugin.settings.githubBranch)
          .onChange(async (val) => {
            this.plugin.settings.githubBranch = val.trim() || "master";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("GitHub fine-grained PAT")
      .setDesc("Scoped to this single repo with Contents: Read and write permission.")
      .addText((text) => {
        text.inputEl.type = "password";
        text.inputEl.addClass("eleventy-publisher-input-wide");
        text
          .setPlaceholder("github_pat_...")
          .setValue(this.plugin.settings.githubToken)
          .onChange(async (val) => {
            this.plugin.settings.githubToken = val.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Quick Posts vault folder")
      .setDesc("Folder where local copies are saved when Save copy to vault is enabled.")
      .addText((text) => {
        text
          .setPlaceholder("Blog Post Ideas/Quick Posts")
          .setValue(this.plugin.settings.quickPostsFolder)
          .onChange(async (val) => {
            this.plugin.settings.quickPostsFolder = val.trim() || "Blog Post Ideas/Quick Posts";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Media storage backend")
      .setDesc("Repo-local stores attachments under media/notes/ (R2 can be added later).")
      .addDropdown((dropdown) => {
        dropdown
          .addOption("github", "GitHub Repository (repo-local)")
          .setValue(this.plugin.settings.mediaBackend || "github")
          .onChange(async (val) => {
            this.plugin.settings.mediaBackend = val;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Max image dimension (px)")
      .setDesc("Longest edge when compressing photos (default 1600).")
      .addText((text) => {
        text
          .setPlaceholder("1600")
          .setValue(String(this.plugin.settings.maxImageDimension || 1600))
          .onChange(async (val) => {
            const parsed = Number(val.trim());
            if (Number.isInteger(parsed) && parsed >= 400 && parsed <= 4096) {
              this.plugin.settings.maxImageDimension = parsed;
              await this.plugin.saveSettings();
            }
          });
      });

    new Setting(containerEl)
      .setName("Image JPEG quality")
      .setDesc("Compression quality between 0.5 and 0.95 (default 0.82).")
      .addText((text) => {
        text
          .setPlaceholder("0.82")
          .setValue(String(this.plugin.settings.imageQuality || 0.82))
          .onChange(async (val) => {
            const parsed = Number(val.trim());
            if (Number.isFinite(parsed) && parsed >= 0.5 && parsed <= 0.95) {
              this.plugin.settings.imageQuality = parsed;
              await this.plugin.saveSettings();
            }
          });
      });

    new Setting(containerEl)
      .setName("Save copy to vault by default")
      .setDesc("Default state of the Save copy to vault toggle in the Quick Post modal.")
      .addToggle((toggle) => {
        toggle.setValue(Boolean(this.plugin.settings.saveQuickPostToVault)).onChange(async (val) => {
          this.plugin.settings.saveQuickPostToVault = val;
          await this.plugin.saveSettings();
        });
      });

    if (!Platform.isDesktopApp) {
      return;
    }

    containerEl.createEl("h2", { text: "Full-Post Local Publishing (Desktop Only)" });

    new Setting(containerEl)
      .setName("Site repository path")
      .setDesc("Local path to your site repository clone.")
      .addText((text) => {
        text
          .setPlaceholder("C:\\path\\to\\your\\site-repo")
          .setValue(this.plugin.settings.repoPath)
          .onChange(async (val) => {
            this.plugin.settings.repoPath = val.trim();
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Node.js executable")
      .setDesc("Command or full path to node (use full path if Obsidian cannot find node in PATH).")
      .addText((text) => {
        text
          .setPlaceholder("node")
          .setValue(this.plugin.settings.nodePath)
          .onChange(async (val) => {
            this.plugin.settings.nodePath = val.trim() || "node";
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("Local preview port")
      .setDesc("Port used by Eleventy dev server during Preview (default 8111).")
      .addText((text) => {
        text
          .setPlaceholder("8111")
          .setValue(String(this.plugin.settings.previewPort || 8111))
          .onChange(async (val) => {
            const parsedPort = Number(val.trim());
            if (Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535) {
              this.plugin.settings.previewPort = parsedPort;
              await this.plugin.saveSettings();
            }
          });
      });

    new Setting(containerEl)
      .setName("Push preview branch to GitHub")
      .setDesc("If enabled, Preview commits and pushes post/<slug> to origin as well as starting local Eleventy.")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.pushPreviewBranch).onChange(async (val) => {
          this.plugin.settings.pushPreviewBranch = val;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Keep preview branch after publish")
      .setDesc("If enabled, post/<slug> is kept instead of deleted after merging into master.")
      .addToggle((toggle) => {
        toggle.setValue(this.plugin.settings.keepBranchOnPublish).onChange(async (val) => {
          this.plugin.settings.keepBranchOnPublish = val;
          await this.plugin.saveSettings();
        });
      });
  }
}

class EleventyPublisherPlugin extends Plugin {
  async onload() {
    await this.loadSettings();

    // Cross-platform Quick Post (Android & Desktop)
    this.addRibbonIcon("zap", "New Quick Post to robertmaxrees.com", () => {
      this.openQuickPostModal();
    });

    this.addCommand({
      id: "open-eleventy-quick-post-modal",
      name: "New Quick Post to robertmaxrees.com",
      callback: () => {
        this.openQuickPostModal();
      }
    });

    this.registerObsidianProtocolHandler("eleventy-quick-post", (params) => {
      const initialValues = {
        title: typeof params.title === "string" ? params.title : "",
        body:
          typeof params.body === "string"
            ? params.body
            : typeof params.text === "string"
              ? params.text
              : "",
        tagsText: typeof params.tags === "string" ? params.tags : ""
      };
      this.openQuickPostModal(initialValues);
    });

    // Desktop-only full-post git/Eleventy publisher
    if (Platform.isDesktopApp) {
      this.addRibbonIcon("upload-cloud", "Preview or publish post", () => {
        this.openPublishModal();
      });

      this.addCommand({
        id: "open-eleventy-publish-modal",
        name: "Preview or publish current note to robertmaxrees.com",
        checkCallback: (checking) => {
          const activeFile = this.app.workspace.getActiveFile();
          if (activeFile instanceof TFile && activeFile.extension === "md") {
            if (!checking) {
              new EleventyPublishModal(this.app, this, activeFile).open();
            }
            return true;
          }
          return false;
        }
      });
    }

    this.addSettingTab(new EleventyPublisherSettingTab(this.app, this));
  }

  openQuickPostModal(initialValues = {}) {
    new QuickPostModal(this.app, this, initialValues).open();
  }

  openPublishModal() {
    if (!Platform.isDesktopApp) {
      new Notice("Full-post local publishing is Desktop-only. Use Quick Post on mobile.");
      return;
    }
    const activeFile = this.app.workspace.getActiveFile();
    if (!(activeFile instanceof TFile) || activeFile.extension !== "md") {
      new Notice("Open a Markdown note first.");
      return;
    }
    new EleventyPublishModal(this.app, this, activeFile).open();
  }

  async loadSettings() {
    const saved = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, saved || {});
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

module.exports = EleventyPublisherPlugin;
