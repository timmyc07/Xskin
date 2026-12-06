import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadTheme } from "./injector.mjs";

const script = fileURLToPath(import.meta.url);
const launcher = path.join(path.dirname(script), "../bin/CodexLauncher");
const run = promisify(execFile);
const posterPrefix = "background-video-poster-";

export function startupPreviewName(image) {
  return `startup-preview-${createHash("sha256").update(image).digest("hex")}.jpg`;
}

async function writeArtwork(command, directory, sourceName, name) {
  const output = path.join(directory, name);
  const temporary = path.join(directory, `.artwork-${randomUUID()}.jpg`);
  try {
    await run(launcher, [command, path.join(directory, sourceName), temporary], { timeout: 15000 });
    await fs.chmod(temporary, 0o600);
    await fs.rename(temporary, output);
    return name;
  } catch (error) {
    // A video can be playable in Chromium even if AVFoundation cannot extract a frame.
    console.error(`Could not prepare the startup artwork: ${String(error.stderr || error.code).trim()}`);
    return null;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export function writeVideoPoster(directory, videoName) {
  return writeArtwork("--write-video-poster", directory, videoName, `${posterPrefix}${randomUUID()}.jpg`);
}

export function writeStartupPreview(directory, imageName) {
  return writeArtwork("--write-image-preview", directory, imageName, startupPreviewName(imageName));
}

export async function prepareSavedVideoPoster(directory, theme) {
  if (theme.image.startsWith(posterPrefix)) return theme.image;
  const poster = await writeVideoPoster(directory, theme.video);
  if (!poster) return theme.image;
  const temporary = path.join(directory, `.poster-${randomUUID()}.json`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify({ ...theme, image: poster }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, path.join(directory, "theme.json"));
    return poster;
  } catch (error) {
    await fs.rm(path.join(directory, poster), { force: true });
    throw error;
  } finally { await fs.rm(temporary, { force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  const { raw, assetsRoot } = await loadTheme(process.argv[2]);
  if (raw.video) process.stdout.write(await prepareSavedVideoPoster(assetsRoot, raw));
  else {
    await writeStartupPreview(assetsRoot, raw.image);
    process.stdout.write(raw.image);
  }
}
