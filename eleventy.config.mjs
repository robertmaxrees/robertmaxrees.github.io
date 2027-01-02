import { DateTime } from "luxon";
import markdownIt from "markdown-it";
import markdownItAnchor from "markdown-it-anchor";

import pluginRss from "@11ty/eleventy-plugin-rss";
import pluginSyntaxHighlight from "@11ty/eleventy-plugin-syntaxhighlight";
import pluginNavigation from "@11ty/eleventy-navigation";

export default function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy("img");
  eleventyConfig.addPassthroughCopy("media");
  eleventyConfig.addPassthroughCopy("css");
  eleventyConfig.addPassthroughCopy("js");
  eleventyConfig.addPassthroughCopy("CNAME");

  eleventyConfig.addPlugin(pluginRss);
  eleventyConfig.addPlugin(pluginSyntaxHighlight, {
    preAttributes: {
      tabindex: 0
    }
  });
  eleventyConfig.addPlugin(pluginNavigation);

  eleventyConfig.addFilter("readableDate", function (dateObj) {
    return DateTime.fromJSDate(dateObj, { zone: "utc" }).toFormat("dd LLL yyyy");
  });

  eleventyConfig.addFilter("readableDateTime", function (dateObj) {
    const dt = DateTime.fromJSDate(dateObj, { zone: "utc" });
    if (dt.hour === 0 && dt.minute === 0 && dt.second === 0) {
      return dt.toFormat("dd LLL yyyy");
    }
    return dt.toFormat("dd LLL yyyy, HH:mm 'UTC'");
  });

  // https://html.spec.whatwg.org/multipage/common-microsyntaxes.html#valid-date-string
  eleventyConfig.addFilter("htmlDateString", function (dateObj) {
    return DateTime.fromJSDate(dateObj, { zone: "utc" }).toFormat("yyyy-LL-dd");
  });

  // Get the first `n` elements of a collection (or last `-n` when negative).
  eleventyConfig.addFilter("head", function (array, n) {
    if (!Array.isArray(array) || array.length === 0) {
      return [];
    }
    if (n < 0) {
      return array.slice(n);
    }

    return array.slice(0, n);
  });

  eleventyConfig.addFilter("min", function (...numbers) {
    return Math.min(...numbers);
  });

  function filterTagList(tags) {
    return (tags || []).filter(function (tag) {
      return ["all", "nav", "post", "posts", "notes", "feedItems"].indexOf(tag) === -1;
    });
  }

  eleventyConfig.addFilter("filterTagList", filterTagList);

  // Combined posts and notes sorted chronologically ascending.
  eleventyConfig.addCollection("feedItems", function (collection) {
    const posts = collection.getFilteredByTag("posts");
    const notes = collection.getFilteredByTag("notes");
    return [...posts, ...notes].sort(function (a, b) {
      return a.date - b.date;
    });
  });

  // Create a sorted array of all user-facing tags across collections.
  eleventyConfig.addCollection("tagList", function (collection) {
    const tagSet = new Set();
    collection.getAll().forEach(function (item) {
      (item.data.tags || []).forEach(function (tag) {
        tagSet.add(tag);
      });
    });

    return filterTagList([...tagSet]).sort(function (a, b) {
      return a.localeCompare(b);
    });
  });

  const markdownLibrary = markdownIt({
    html: true,
    linkify: true
  }).use(markdownItAnchor, {
    permalink: markdownItAnchor.permalink.ariaHidden({
      placement: "after",
      class: "direct-link",
      symbol: "#"
    }),
    level: [1, 2, 3, 4, 5, 6],
    slugify: eleventyConfig.getFilter("slugify")
  });
  eleventyConfig.setLibrary("md", markdownLibrary);

  return {
    templateFormats: [
      "md",
      "njk",
      "html",
      "liquid"
    ],
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    pathPrefix: "/",
    dir: {
      input: ".",
      includes: "_includes",
      data: "_data",
      output: "_site"
    }
  };
}
