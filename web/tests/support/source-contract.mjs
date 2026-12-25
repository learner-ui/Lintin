import { readFile } from "node:fs/promises";

const sourceRoot = new URL("../../../src/podcast_news_lab/", import.meta.url);
const appRoot = new URL("../../app/", import.meta.url);

export async function readPythonSources(...paths) {
  const sources = await Promise.all(
    paths.map((path) => readFile(new URL(path, sourceRoot), "utf8")),
  );
  return sources.join("\n");
}

export async function readStylesheets(...paths) {
  const styles = await Promise.all(
    paths.map((path) => readFile(new URL(path, appRoot), "utf8")),
  );
  return styles.join("\n");
}

export async function readStyleManifest(path) {
  return readFile(new URL(path, appRoot), "utf8");
}

const globalStylePaths = [
  "globals-foundation.css",
  "globals-shell.css",
  "globals-home-library.css",
  "globals-episode.css",
  "globals-mindmap.css",
  "globals-shownotes-dialogs.css",
  "globals-settings.css",
  "globals-theme.css",
  "globals-ask-jobs-upload.css",
  "globals-responsive.css",
];

const podwiseStylePaths = [
  "podwise-shell-episode.css",
  "podwise-workspace-content.css",
  "podwise-responsive.css",
  "podwise-mindmap.css",
];

export function readGlobalStyles() {
  return readStylesheets(...globalStylePaths);
}

export function readPodwiseStyles() {
  return readStylesheets(...podwiseStylePaths);
}
