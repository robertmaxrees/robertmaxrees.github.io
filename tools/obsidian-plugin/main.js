"use strict";

const { Plugin, Modal, PluginSettingTab, Setting, Notice, TFile } = require("obsidian");
const { execFile } = require("child_process");
const path = require("path");

const DEFAULT_SETTINGS = {
  repoPath: "",
  nodePath: "node",
  previewPort: 8111,
  keepBranchOnPublish: false,
  pushPreviewBranch: true
};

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
 * Normalize tags from frontmatter into a comma-separated string for editing.
 * @param {unknown} rawTags
 * @returns {string}
 */
function formatTagsForInput(rawTags) {
  if (Array.isArray(rawTags)) {
    return rawTags
      .map((item) => String(item).trim().replace(/^#+/, ""))
      .filter((item) => item.length > 0 && item.toLowerCase() !== "posts")
      .join(", ");
  }
  if (typeof rawTags === "string") {
    return rawTags
      .split(",")
      .map((item) => item.trim().replace(/^#+/, ""))
      .filter((item) => item.length > 0 && item.toLowerCase() !== "posts")
      .join(", ");
  }
  return "general";
}

/**
 * Parse comma-separated tags from modal input into a deduplicated array.
 * @param {string} input
 * @returns {string[]}
 */
function parseTagsInput(input) {
  const parts = String(input)
    .split(",")
    .map((item) => item.trim().replace(/^#+/, ""))
    .filter((item) => item.length > 0 && item.toLowerCase() !== "posts");

  const seen = new Set();
  const unique = [];
  for (const tag of parts) {
    const lower = tag.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(tag);
    }
  }

  if (unique.length === 0) {
    return ["general"];
  }
  return unique;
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
    const tags = parseTagsInput(this.formState.tagsText);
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
      const noteAbsPath = path.join(vaultBasePath, this.file.path);
      const scriptPath = path.join(repoPath, "scripts", "publish-from-obsidian.mjs");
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
        execFile(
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

    containerEl.createEl("h2", { text: "Eleventy Publisher Settings" });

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

    this.addSettingTab(new EleventyPublisherSettingTab(this.app, this));
  }

  openPublishModal() {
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
