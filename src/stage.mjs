import fs from "node:fs";
import path from "node:path";
import { writeAntigravityStsFile, writeOpenCodeStsFile } from "./sts.mjs";

function matchesSimpleGlob(filename, pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i").test(filename);
}

function isExcludedFile(filename, patterns) {
  return patterns.some((pat) => matchesSimpleGlob(filename, pat));
}

function copyPreservingMtime(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const srcStat = fs.statSync(src);
  const destStat = fs.statSync(dest, { throwIfNoEntry: false });

  // Skip copy if destination already matches size and mtime (keeps hf buckets sync fast)
  if (
    destStat &&
    destStat.size === srcStat.size &&
    Math.abs(destStat.mtimeMs - srcStat.mtimeMs) < 10
  ) {
    return false;
  }

  fs.copyFileSync(src, dest);
  fs.utimesSync(dest, srcStat.atime, srcStat.mtime);
  return true;
}

function walkDirectory(rootDir, { excludeDirNames, excludeFilePatterns }) {
  const files = [];
  if (!rootDir || !fs.existsSync(rootDir)) return files;

  const excludedDirs = new Set(excludeDirNames || []);

  function walk(currentDir) {
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (excludedDirs.has(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        if (isExcludedFile(entry.name, excludeFilePatterns || [])) continue;
        const relPath = path.relative(rootDir, fullPath);
        files.push({ fullPath, relPath, name: entry.name });
      }
    }
  }

  walk(rootDir);
  return files;
}

function collectAllFiles(rootDir) {
  const files = [];
  if (!rootDir || !fs.existsSync(rootDir)) return files;
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) files.push(full);
    }
  }
  walk(rootDir);
  return files;
}

function pruneEmptyDirs(rootDir) {
  if (!fs.existsSync(rootDir)) return;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(rootDir, entry.name);
    pruneEmptyDirs(full);
    if (fs.readdirSync(full).length === 0) {
      fs.rmdirSync(full);
    }
  }
}

/**
 * Stage a session into a uniform local mirror:
 *   <stagingDir>/
 *     session.json
 *     traces/
 *     artifacts/
 *     screenshots/
 */
export function stageSession({ descriptor, sessionInfo, config }) {
  const stagingDir = path.join(
    config.stateDir,
    "staging",
    ...sessionInfo.folderName.split("/")
  );
  fs.mkdirSync(stagingDir, { recursive: true });

  const screenshotExts = new Set(
    (config.screenshotExtensions || []).map((e) => e.toLowerCase())
  );
  const artifactExts = new Set(
    (config.artifactExtensions || []).map((e) => e.toLowerCase())
  );

  const planned = new Map(); // destPath -> srcPath
  const counts = { traces: 0, artifacts: 0, screenshots: 0 };

  const addPlanned = (category, relPath, srcPath) => {
    const safeRel = relPath.replace(/^(\.\.[/\\])+/, "");
    const destPath = path.join(stagingDir, category, safeRel);
    if (!planned.has(destPath)) {
      planned.set(destPath, { srcPath, category });
      counts[category] += 1;
    }
  };

  const generatedFiles = new Set();

  // 1. Primary & extra trace files -> traces/
  const shouldConvertAntigravity =
    descriptor.agent === "antigravity" && config.convertToSts !== false;
  const shouldConvertOpenCode =
    descriptor.agent === "open-code" &&
    config.convertToSts !== false &&
    Boolean(descriptor.transcriptPath) &&
    path.extname(descriptor.transcriptPath).toLowerCase() === ".json" &&
    fs.existsSync(descriptor.transcriptPath);

  if (shouldConvertAntigravity) {
    const fullCandidate = config.includeFullTranscript
      ? (descriptor.extraTraceFiles || []).find(
          (p) => p && fs.existsSync(p) && path.basename(p) === "transcript_full.jsonl"
        )
      : null;
    const stsSource =
      fullCandidate ||
      (descriptor.transcriptPath && fs.existsSync(descriptor.transcriptPath)
        ? descriptor.transcriptPath
        : null);

    if (stsSource) {
      const stsDest = path.join(stagingDir, "traces", "trace.jsonl");
      fs.mkdirSync(path.dirname(stsDest), { recursive: true });
      writeAntigravityStsFile({
        sourcePath: stsSource,
        destPath: stsDest,
        sessionInfo,
        descriptor,
      });
      generatedFiles.add(stsDest);
      counts.traces += 1;
    }
  } else if (shouldConvertOpenCode) {
    const stsDest = path.join(stagingDir, "traces", "trace.jsonl");
    fs.mkdirSync(path.dirname(stsDest), { recursive: true });
    writeOpenCodeStsFile({
      sourcePath: descriptor.transcriptPath,
      destPath: stsDest,
      sessionInfo,
      descriptor,
    });
    generatedFiles.add(stsDest);
    counts.traces += 1;
  }

  const convertedToSts = shouldConvertAntigravity || shouldConvertOpenCode;
  const copyRawTraces = !convertedToSts || config.keepRawTranscript;

  if (
    copyRawTraces &&
    descriptor.transcriptPath &&
    fs.existsSync(descriptor.transcriptPath)
  ) {
    addPlanned(
      "traces",
      path.basename(descriptor.transcriptPath),
      descriptor.transcriptPath
    );

    if (config.includeTranscriptChunks) {
      const chunksDir = path.join(
        path.dirname(descriptor.transcriptPath),
        "chunks"
      );
      if (fs.existsSync(chunksDir) && fs.statSync(chunksDir).isDirectory()) {
        for (const f of walkDirectory(chunksDir, {
          excludeDirNames: [],
          excludeFilePatterns: config.excludeFilePatterns,
        })) {
          addPlanned("traces", path.join("chunks", f.relPath), f.fullPath);
        }
      }
    }
  }

  if (copyRawTraces && config.includeFullTranscript) {
    for (const extra of descriptor.extraTraceFiles || []) {
      if (extra && fs.existsSync(extra)) {
        addPlanned("traces", path.basename(extra), extra);
      }
    }
  }

  // Track already-included trace paths so directory scans don't duplicate them
  const traceSourcePaths = new Set(
    [descriptor.transcriptPath, ...(descriptor.extraTraceFiles || [])]
      .filter(Boolean)
      .map((p) => path.resolve(p))
  );

  // 2. Mixed scan directories -> auto-route by extension into screenshots/ vs artifacts/
  for (const dir of descriptor.scanDirs || []) {
    for (const f of walkDirectory(dir, {
      excludeDirNames: config.excludeDirNames,
      excludeFilePatterns: config.excludeFilePatterns,
    })) {
      if (traceSourcePaths.has(path.resolve(f.fullPath))) continue;
      const ext = path.extname(f.name).toLowerCase();
      if (screenshotExts.has(ext)) {
        addPlanned("screenshots", f.relPath, f.fullPath);
      } else if (ext === ".jsonl") {
        addPlanned("traces", f.relPath, f.fullPath);
      } else if (artifactExts.size === 0 || artifactExts.has(ext)) {
        addPlanned("artifacts", f.relPath, f.fullPath);
      }
    }
  }

  // 3. Explicit artifact directories -> artifacts/ (still routing images to screenshots/)
  for (const dir of descriptor.artifactDirs || []) {
    for (const f of walkDirectory(dir, {
      excludeDirNames: config.excludeDirNames,
      excludeFilePatterns: config.excludeFilePatterns,
    })) {
      if (traceSourcePaths.has(path.resolve(f.fullPath))) continue;
      const ext = path.extname(f.name).toLowerCase();
      if (screenshotExts.has(ext)) {
        addPlanned("screenshots", f.relPath, f.fullPath);
      } else {
        addPlanned("artifacts", f.relPath, f.fullPath);
      }
    }
  }

  // 4. Explicit screenshot directories -> screenshots/
  for (const dir of descriptor.screenshotDirs || []) {
    for (const f of walkDirectory(dir, {
      excludeDirNames: config.excludeDirNames,
      excludeFilePatterns: config.excludeFilePatterns,
    })) {
      addPlanned("screenshots", f.relPath, f.fullPath);
    }
  }

  // 5. Materialize planned files
  let copiedFiles = 0;
  for (const [destPath, { srcPath }] of planned.entries()) {
    if (copyPreservingMtime(srcPath, destPath)) {
      copiedFiles += 1;
    }
  }

  // 6. Write normalized session.json (only rewrite if content changed so mtime stays stable)
  const metadataPath = path.join(stagingDir, "session.json");
  const metadata = {
    schemaVersion: 1,
    project: sessionInfo.project || sessionInfo.folderName.split("/")[0],
    folderName: sessionInfo.folderName,
    agent: descriptor.agent,
    sessionId: descriptor.sessionId,
    startedAt: sessionInfo.startedAt,
    title: sessionInfo.title,
    model: sessionInfo.model || null,
    cwd: descriptor.cwd || null,
    workspacePaths: descriptor.workspacePaths || [],
    counts,
  };
  const metadataJson = `${JSON.stringify(metadata, null, 2)}\n`;
  const prevMetadata = fs.existsSync(metadataPath)
    ? fs.readFileSync(metadataPath, "utf8")
    : null;
  if (prevMetadata !== metadataJson) {
    fs.writeFileSync(metadataPath, metadataJson, "utf8");
  }

  // 7. Remove stale files from local staging mirror
  const validFiles = new Set([
    ...planned.keys(),
    ...generatedFiles,
    metadataPath,
  ]);
  for (const existing of collectAllFiles(stagingDir)) {
    if (!validFiles.has(existing)) {
      fs.rmSync(existing, { force: true });
    }
  }
  pruneEmptyDirs(stagingDir);

  return {
    stagingDir,
    counts,
    copiedFiles,
    totalFiles: validFiles.size,
  };
}
