#!/usr/bin/env node
/**
 * Standalone macOS Arc Boosts importer (Boosts 1.0 + Boosts 2.0 Firestore LevelDB).
 * Zero external dependencies — includes a pure-JS Snappy + LevelDB SSTable +
 * Firestore Protobuf decoder so it reads Arc Boosts 2.0 directly and strictly read-only.
 *
 * Usage:
 *   node scripts/import-arc-boosts.mjs [options]
 *
 * Options:
 *   --dry-run               Preview what would be imported without writing files
 *   --only-active           Only import Boosts 2.0 entries that were active in Arc
 *   --target <dir>          Target Ardia boosts dir (default: ~/.config/ardia/boosts)
 *   --arc-dir <dir>         Legacy Arc Boosts 1.0 dir (default: ~/Library/Application Support/Arc/boosts)
 *   --firestore-dir <dir>   Arc Firestore LevelDB dir (default: ~/Library/Application Support/firestore/Arc/bcny-arc-server/main)
 *   --help                  Show this help message
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LIMITS,
  arcImportBoost,
  defaultBoost,
  makeBoostId,
  patternForHost,
  sanitizeBoost,
  serializeBoostJson,
} from "../plugins/boosts/src/boosts.ts";

const HOME = os.homedir();
const DEFAULT_TARGET_DIR = path.join(HOME, ".config", "ardia", "boosts");
const DEFAULT_ARC_DIR = path.join(HOME, "Library", "Application Support", "Arc", "boosts");
const DEFAULT_FIRESTORE_DIR = path.join(
  HOME,
  "Library",
  "Application Support",
  "firestore",
  "Arc",
  "bcny-arc-server",
  "main",
);

const LEVELDB_MAGIC_HEX = "57fb808b247547db";
const MAX_SNAPPY_BLOCK = 16 * 1024 * 1024;
const MAX_DB_FILE_BYTES = 128 * 1024 * 1024;

function printHelp() {
  console.log(`Usage: node scripts/import-arc-boosts.mjs [options]

Imports Arc Boosts into Ardia's file-backed boosts folder (boost.json + styles.css + script.js).
Reads both legacy Arc Boosts 1.0 folders (manifest.json) and modern Arc Boosts 2.0
from Arc's local Firestore LevelDB cache (strictly read-only).

Options:
  --dry-run               Report what would be imported without writing files
  --only-active           Only import Boosts 2.0 entries marked active in Arc
  --target <dir>          Target Ardia boosts dir (default: ${DEFAULT_TARGET_DIR})
  --arc-dir <dir>         Legacy Arc Boosts 1.0 dir (default: ${DEFAULT_ARC_DIR})
  --firestore-dir <dir>   Arc Firestore LevelDB dir (default: ${DEFAULT_FIRESTORE_DIR})
  --help                  Show this help message`);
}

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    onlyActive: false,
    target: DEFAULT_TARGET_DIR,
    arcDir: DEFAULT_ARC_DIR,
    firestoreDir: DEFAULT_FIRESTORE_DIR,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--only-active") opts.onlyActive = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--target" && argv[i + 1]) opts.target = path.resolve(argv[++i]);
    else if (arg === "--arc-dir" && argv[i + 1]) opts.arcDir = path.resolve(argv[++i]);
    else if (arg === "--firestore-dir" && argv[i + 1]) opts.firestoreDir = path.resolve(argv[++i]);
    else if (arg.startsWith("--target=")) opts.target = path.resolve(arg.slice("--target=".length));
    else if (arg.startsWith("--arc-dir=")) opts.arcDir = path.resolve(arg.slice("--arc-dir=".length));
    else if (arg.startsWith("--firestore-dir=")) opts.firestoreDir = path.resolve(arg.slice("--firestore-dir=".length));
    else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

function dirExists(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function readTextOptional(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function safeJoinReal(baseDir, relPath) {
  const resolvedBase = fs.realpathSync(baseDir);
  const candidate = path.resolve(resolvedBase, relPath);
  if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) return null;
  try {
    const realCandidate = fs.realpathSync(candidate);
    if (realCandidate !== resolvedBase && !realCandidate.startsWith(resolvedBase + path.sep)) return null;
    return realCandidate;
  } catch {
    return null;
  }
}

function loadExistingBoosts(targetDir) {
  const takenIds = new Set();
  const existingKeys = new Set();
  if (!dirExists(targetDir)) return { takenIds, existingKeys };

  for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || !entry.isDirectory()) continue;
    takenIds.add(entry.name);
    const metaRaw = readTextOptional(path.join(targetDir, entry.name, "boost.json"));
    if (!metaRaw) continue;
    try {
      const meta = JSON.parse(metaRaw);
      const name = typeof meta.name === "string" ? meta.name.trim().toLowerCase() : "";
      const matches = Array.isArray(meta.matches) ? meta.matches.join("|").toLowerCase() : "";
      if (name && matches) existingKeys.add(`${name}::${matches}`);
    } catch {
      // Ignore invalid existing boost.json
    }
  }
  return { takenIds, existingKeys };
}

function dedupeKey(boost) {
  return `${boost.name.trim().toLowerCase()}::${boost.matches.join("|").toLowerCase()}`;
}

function writeBoostFolder(targetDir, boost, dryRun) {
  const folder = path.join(targetDir, boost.id);
  if (dryRun) return folder;
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "boost.json"), serializeBoostJson(boost), "utf8");
  fs.writeFileSync(path.join(folder, "styles.css"), boost.css, "utf8");
  fs.writeFileSync(path.join(folder, "script.js"), boost.js, "utf8");
  return folder;
}

// ---------- Legacy Arc Boosts 1.0 ----------

function importLegacyArcBoosts(arcDir, takenIds, existingKeys) {
  const toImport = [];
  const skipped = [];
  if (!dirExists(arcDir)) return { found: false, toImport, skipped };

  for (const entry of fs.readdirSync(arcDir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || !entry.isDirectory()) continue;
    const folder = path.join(arcDir, entry.name);
    const manifestPath = safeJoinReal(folder, "manifest.json");
    if (!manifestPath) {
      skipped.push(`${entry.name}: missing manifest.json`);
      continue;
    }
    const manifestText = readTextOptional(manifestPath);
    if (!manifestText) {
      skipped.push(`${entry.name}: empty manifest.json`);
      continue;
    }
    let manifest;
    try {
      manifest = JSON.parse(manifestText);
    } catch {
      skipped.push(`${entry.name}: invalid manifest.json`);
      continue;
    }

    const files = {};
    const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
    for (const script of scripts) {
      if (!script || typeof script !== "object") continue;
      for (const field of ["css", "js"]) {
        const list = Array.isArray(script[field]) ? script[field] : [];
        for (const rel of list) {
          if (typeof rel !== "string") continue;
          const resolved = safeJoinReal(folder, rel);
          if (resolved) files[rel] = readTextOptional(resolved);
        }
      }
    }

    const boost = arcImportBoost(manifest, files, takenIds, Math.random().toString(36).slice(2, 6), Date.now());
    if (!boost) {
      skipped.push(`${entry.name}: no valid site pattern`);
      continue;
    }
    const key = dedupeKey(boost);
    if (existingKeys.has(key)) {
      skipped.push(`${boost.name}: already exists`);
      continue;
    }
    takenIds.add(boost.id);
    existingKeys.add(key);
    toImport.push(boost);
  }
  return { found: true, toImport, skipped };
}

// ---------- Pure-JS Snappy + LevelDB + Firestore Protobuf Decoder ----------

function uncompressSnappy(buf) {
  let pos = 0;
  let outLen = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    outLen |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 35) return null;
  }
  if (outLen <= 0 || outLen > MAX_SNAPPY_BLOCK) return null;
  const out = Buffer.allocUnsafe(outLen);
  let outPos = 0;
  while (pos < buf.length && outPos < outLen) {
    const tag = buf[pos++];
    const type = tag & 3;
    if (type === 0) {
      let len = (tag >> 2) + 1;
      if (len > 60) {
        const extra = len - 60;
        if (pos + extra > buf.length) return null;
        len = 0;
        for (let i = 0; i < extra; i += 1) len |= buf[pos++] << (8 * i);
        len += 1;
      }
      if (pos + len > buf.length || outPos + len > outLen) return null;
      buf.copy(out, outPos, pos, pos + len);
      pos += len;
      outPos += len;
    } else {
      let len;
      let offset;
      if (type === 1) {
        if (pos >= buf.length) return null;
        len = ((tag >> 2) & 7) + 4;
        offset = ((tag & 0xe0) << 3) | buf[pos++];
      } else if (type === 2) {
        if (pos + 2 > buf.length) return null;
        len = (tag >> 2) + 1;
        offset = buf[pos] | (buf[pos + 1] << 8);
        pos += 2;
      } else {
        if (pos + 4 > buf.length) return null;
        len = (tag >> 2) + 1;
        offset = (buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16) | (buf[pos + 3] << 24)) >>> 0;
        pos += 4;
      }
      if (offset === 0 || offset > outPos || outPos + len > outLen) return null;
      for (let i = 0; i < len; i += 1) out[outPos + i] = out[outPos - offset + i];
      outPos += len;
    }
  }
  return outPos === outLen ? out : null;
}

function readVarint(buf, pos) {
  let val = 0;
  let shift = 0;
  while (pos < buf.length) {
    const b = buf[pos++];
    val += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return [val, pos];
    shift += 7;
    if (shift > 56) return null;
  }
  return null;
}

function readBlockEntries(blk) {
  if (!blk || blk.length < 4) return [];
  const numRestarts = blk.readUInt32LE(blk.length - 4);
  const limit = blk.length - 4 - numRestarts * 4;
  if (limit < 0 || limit > blk.length) return [];
  const entries = [];
  let pos = 0;
  let lastKey = Buffer.alloc(0);
  while (pos < limit) {
    const sh = readVarint(blk, pos);
    if (!sh) break;
    const ns = readVarint(blk, sh[1]);
    if (!ns) break;
    const vl = readVarint(blk, ns[1]);
    if (!vl) break;
    const keyEnd = vl[1] + ns[0];
    const valEnd = keyEnd + vl[0];
    if (valEnd > limit) break;
    const keyDelta = blk.subarray(vl[1], keyEnd);
    const key = Buffer.concat([lastKey.subarray(0, sh[0]), keyDelta]);
    const val = blk.subarray(keyEnd, valEnd);
    pos = valEnd;
    lastKey = key;
    entries.push({ key, val });
  }
  return entries;
}

function readSstableEntries(buf) {
  if (buf.length < 48) return [];
  if (buf.subarray(buf.length - 8).toString("hex") !== LEVELDB_MAGIC_HEX) return [];
  const footer = buf.subarray(buf.length - 48, buf.length - 8);
  const r1 = readVarint(footer, 0);
  if (!r1) return [];
  const r2 = readVarint(footer, r1[1]);
  if (!r2) return [];
  const r3 = readVarint(footer, r2[1]);
  if (!r3) return [];
  const r4 = readVarint(footer, r3[1]);
  if (!r4) return [];
  const readBlock = (off, size) => {
    if (off < 0 || size < 0 || off + size + 5 > buf.length) return null;
    const raw = buf.subarray(off, off + size);
    const comp = buf[off + size];
    if (comp === 0) return raw;
    if (comp === 1) return uncompressSnappy(raw);
    return null;
  };
  const idx = readBlock(r3[0], r4[0]);
  if (!idx) return [];
  const entries = [];
  for (const e of readBlockEntries(idx)) {
    const bo = readVarint(e.val, 0);
    if (!bo) continue;
    const bs = readVarint(e.val, bo[1]);
    if (!bs) continue;
    const blk = readBlock(bo[0], bs[0]);
    if (blk) entries.push(...readBlockEntries(blk));
  }
  return entries;
}

function readWalEntries(buf) {
  // LevelDB WAL uses 32KB blocks of [crc32:4][len:2][type:1][payload:len]
  const BLOCK_SIZE = 32768;
  const records = [];
  let frag = [];
  let blockOff = 0;
  while (blockOff < buf.length) {
    const blockEnd = Math.min(buf.length, blockOff + BLOCK_SIZE);
    let pos = blockOff;
    while (pos + 7 <= blockEnd) {
      const len = buf.readUInt16LE(pos + 4);
      const type = buf[pos + 6];
      const payloadStart = pos + 7;
      const payloadEnd = payloadStart + len;
      if (type === 0 || payloadEnd > blockEnd) break;
      const chunk = buf.subarray(payloadStart, payloadEnd);
      if (type === 1) {
        records.push(chunk);
        frag = [];
      } else if (type === 2) {
        frag = [chunk];
      } else if (type === 3 && frag.length > 0) {
        frag.push(chunk);
      } else if (type === 4 && frag.length > 0) {
        frag.push(chunk);
        records.push(Buffer.concat(frag));
        frag = [];
      }
      pos = payloadEnd;
    }
    blockOff += BLOCK_SIZE;
  }

  const entries = [];
  for (const batch of records) {
    if (batch.length < 12) continue;
    let pos = 12; // 8-byte seq + 4-byte count
    while (pos < batch.length) {
      const kind = batch[pos++];
      if (kind === 1) {
        const kl = readVarint(batch, pos);
        if (!kl || kl[1] + kl[0] > batch.length) break;
        const key = batch.subarray(kl[1], kl[1] + kl[0]);
        pos = kl[1] + kl[0];
        const vl = readVarint(batch, pos);
        if (!vl || vl[1] + vl[0] > batch.length) break;
        const val = batch.subarray(vl[1], vl[1] + vl[0]);
        pos = vl[1] + vl[0];
        entries.push({ key, val });
      } else if (kind === 0) {
        const kl = readVarint(batch, pos);
        if (!kl || kl[1] + kl[0] > batch.length) break;
        pos = kl[1] + kl[0];
      } else {
        break;
      }
    }
  }
  return entries;
}

function parseProtoFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const tagR = readVarint(buf, pos);
    if (!tagR) break;
    const tag = tagR[0];
    pos = tagR[1];
    const fn = Math.floor(tag / 8);
    const wt = tag & 7;
    if (wt === 0) {
      const v = readVarint(buf, pos);
      if (!v) break;
      fields.push({ fn, wt, val: v[0] });
      pos = v[1];
    } else if (wt === 1) {
      if (pos + 8 > buf.length) break;
      fields.push({ fn, wt, val: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wt === 2) {
      const l = readVarint(buf, pos);
      if (!l || l[1] + l[0] > buf.length) break;
      fields.push({ fn, wt, val: buf.subarray(l[1], l[1] + l[0]) });
      pos = l[1] + l[0];
    } else if (wt === 5) {
      if (pos + 4 > buf.length) break;
      fields.push({ fn, wt, val: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      break;
    }
  }
  return fields;
}

function decodeFsValue(buf) {
  for (const f of parseProtoFields(buf)) {
    if (f.fn === 1 && f.wt === 0) return Boolean(f.val);
    if (f.fn === 2 && f.wt === 0) return f.val;
    if (f.fn === 3 && f.wt === 1) return f.val.readDoubleLE(0);
    if (f.fn === 17 && f.wt === 2) return f.val.toString("utf8");
    if (f.fn === 18 && f.wt === 2) return f.val;
    if (f.fn === 9 && f.wt === 2) {
      return parseProtoFields(f.val)
        .filter((e) => e.fn === 1 && e.wt === 2)
        .map((e) => decodeFsValue(e.val));
    }
    if (f.fn === 6 && f.wt === 2) {
      const m = {};
      for (const e of parseProtoFields(f.val)) {
        if (e.fn === 1 && e.wt === 2) {
          const kv = parseProtoFields(e.val);
          const k = kv.find((x) => x.fn === 1 && x.wt === 2)?.val.toString("utf8");
          const v = kv.find((x) => x.fn === 2 && x.wt === 2);
          if (k && v) m[k] = decodeFsValue(v.val);
        }
      }
      return m;
    }
  }
  return null;
}

function decodeMaybeBoostDoc(val) {
  for (const f of parseProtoFields(val)) {
    if (f.fn === 2 && f.wt === 2) {
      const docFields = parseProtoFields(f.val);
      const docName = docFields.find((x) => x.fn === 1 && x.wt === 2)?.val.toString("utf8") || "";
      if (!docName.includes("/documents/boosts/")) continue;
      const fields = {};
      for (const e of docFields) {
        if (e.fn === 2 && e.wt === 2) {
          const kv = parseProtoFields(e.val);
          const k = kv.find((x) => x.fn === 1 && x.wt === 2)?.val.toString("utf8");
          const v = kv.find((x) => x.fn === 2 && x.wt === 2);
          if (k && v) fields[k] = decodeFsValue(v.val);
        }
      }
      return { docName, fields };
    }
  }
  return null;
}

function readWholeFileReadOnly(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_DB_FILE_BYTES) return null;
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const n = fs.readSync(fd, buf, offset, stat.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return offset === stat.size ? buf : buf.subarray(0, offset);
  } finally {
    fs.closeSync(fd);
  }
}

function mapArcFont(family) {
  if (typeof family !== "string" || !family.trim()) return "default";
  const low = family.trim().toLowerCase();
  if (low.includes("helvetica")) return "helvetica";
  if (low.includes("avenir")) return "avenir";
  if (low.includes("futura")) return "futura";
  if (low.includes("georgia")) return "georgia";
  if (low.includes("iowan")) return "iowan";
  if (low.includes("charter")) return "charter";
  if (low.includes("menlo")) return "menlo";
  if (low.includes("comic")) return "comic";
  return "default";
}

function convertArcBoost2(docId, fields, takenIds, now) {
  const hostPattern = typeof fields.hostPattern === "string" ? fields.hostPattern.trim() : "";
  if (!hostPattern) return { skip: `${docId}: missing hostPattern` };

  let data = null;
  if (typeof fields.data === "string") {
    try {
      data = JSON.parse(fields.data);
    } catch {
      return { skip: `${docId}: unreadable data JSON` };
    }
  } else if (Buffer.isBuffer(fields.data)) {
    try {
      data = JSON.parse(fields.data.toString("utf8"));
    } catch {
      return { skip: `${docId}: unreadable data bytes` };
    }
  }
  if (!data || typeof data !== "object") {
    return { skip: `${hostPattern}: empty boost data` };
  }

  const css = typeof data.css === "string" ? data.css : "";
  const js = typeof data.js === "string" ? data.js : "";
  const zaps = Array.isArray(data.zaps)
    ? data.zaps
        .filter((s) => typeof s === "string" && s.trim().length > 0)
        .slice(0, LIMITS.MAX_ZAPS)
        .map((selector) => ({
          selector: selector.trim(),
          relatedSelector: null,
          useRelated: false,
          relatedCount: 0,
          label: selector.trim(),
        }))
    : [];
  const font = mapArcFont(data.font?.family);
  const scale =
    typeof data.textZoom?.level === "number" && Number.isFinite(data.textZoom.level)
      ? Math.min(150, Math.max(90, Math.round(data.textZoom.level)))
      : 100;
  const rawCase = typeof data.textTransform === "string" ? data.textTransform.toLowerCase() : "none";
  const textCase = rawCase === "uppercase" || rawCase === "lowercase" || rawCase === "capitalize" ? rawCase : "none";
  const invert = data.colorScheme?.colorWheelDriven?._0?.invertLightness === true;

  const hasContent =
    Boolean(css.trim()) ||
    Boolean(js.trim()) ||
    zaps.length > 0 ||
    font !== "default" ||
    scale !== 100 ||
    textCase !== "none" ||
    invert;
  if (!hasContent) {
    return { skip: `${hostPattern}: color-wheel-only boost (no CSS/JS/zaps/font/scale/invert)` };
  }

  const title = typeof fields.title === "string" && fields.title.trim() ? fields.title.trim() : hostPattern;
  const enabled = fields.isActive === true || fields.isActive === "true";
  const match = patternForHost(hostPattern, false);
  const id = makeBoostId(title, takenIds, Math.random().toString(36).slice(2, 6));
  const rawBoost = defaultBoost({
    id,
    name: title,
    matches: [match],
    enabled,
    invert,
    font,
    scale,
    textCase,
    zaps,
    css,
    js,
    createdAt: typeof fields.createdDate === "string" && Date.parse(fields.createdDate) ? Date.parse(fields.createdDate) : now,
    updatedAt: typeof fields.lastModified === "string" && Date.parse(fields.lastModified) ? Date.parse(fields.lastModified) : now,
  });
  const clean = sanitizeBoost(rawBoost, css, js, id);
  if (!clean) return { skip: `${title}: invalid match pattern (${match})` };
  return { boost: clean, activeInArc: enabled };
}

function importFirestoreArcBoosts(firestoreDir, takenIds, existingKeys, onlyActive) {
  const toImport = [];
  const skipped = [];
  if (!dirExists(firestoreDir)) return { found: false, filesScanned: 0, recordsFound: 0, toImport, skipped };

  const files = fs
    .readdirSync(firestoreDir)
    .filter((name) => name.endsWith(".ldb") || name.endsWith(".log"))
    .sort();

  const docs = new Map();
  let filesScanned = 0;

  for (const name of files) {
    const filePath = path.join(firestoreDir, name);
    let buf;
    try {
      buf = readWholeFileReadOnly(filePath);
    } catch {
      continue;
    }
    if (!buf) continue;
    filesScanned += 1;
    const entries = name.endsWith(".ldb") ? readSstableEntries(buf) : readWalEntries(buf);
    for (const { key, val } of entries) {
      if (val.length < 24) continue;
      const ks = key.toString("latin1");
      if (!ks.includes("remote_document") || !ks.includes("boosts")) continue;
      const decoded = decodeMaybeBoostDoc(val);
      if (decoded) docs.set(decoded.docName, decoded.fields);
    }
  }

  const now = Date.now();
  for (const [docName, fields] of docs) {
    const docId = docName.split("/").pop() || docName;
    const res = convertArcBoost2(docId, fields, takenIds, now);
    if (res.skip) {
      skipped.push(res.skip);
      continue;
    }
    if (onlyActive && !res.activeInArc) {
      skipped.push(`${res.boost.name}: inactive in Arc (--only-active)`);
      continue;
    }
    const key = dedupeKey(res.boost);
    if (existingKeys.has(key)) {
      skipped.push(`${res.boost.name}: already exists`);
      continue;
    }
    takenIds.add(res.boost.id);
    existingKeys.add(key);
    toImport.push(res.boost);
  }

  return { found: true, filesScanned, recordsFound: docs.size, toImport, skipped };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  console.log(`Arc Boosts Importer${opts.dryRun ? " (DRY RUN)" : ""}`);
  console.log(`  Target:        ${opts.target}`);
  console.log(`  Legacy dir:    ${opts.arcDir}`);
  console.log(`  Firestore dir: ${opts.firestoreDir}`);
  if (opts.onlyActive) console.log(`  Filter:        only active boosts`);
  console.log("");

  const { takenIds, existingKeys } = loadExistingBoosts(opts.target);
  console.log(`Existing boosts in target: ${takenIds.size}`);

  const legacy = importLegacyArcBoosts(opts.arcDir, takenIds, existingKeys);
  if (!legacy.found) {
    console.log("Legacy Arc Boosts 1.0: directory not found (skipped).");
  } else {
    console.log(
      `Legacy Arc Boosts 1.0: ${opts.dryRun ? "would import" : "importing"} ${legacy.toImport.length}, skipped ${legacy.skipped.length}.`,
    );
  }

  const fsRes = importFirestoreArcBoosts(opts.firestoreDir, takenIds, existingKeys, opts.onlyActive);
  if (!fsRes.found) {
    console.log("Arc Boosts 2.0 (Firestore): directory not found (skipped).");
  } else {
    console.log(
      `Arc Boosts 2.0 (Firestore, read-only): scanned ${fsRes.filesScanned} file(s), decoded ${fsRes.recordsFound} boost doc(s), ${opts.dryRun ? "would import" : "importing"} ${fsRes.toImport.length}, skipped ${fsRes.skipped.length}.`,
    );
  }

  const allImports = [...legacy.toImport, ...fsRes.toImport];
  const allSkipped = [...legacy.skipped, ...fsRes.skipped];

  for (const boost of allImports) {
    const folder = writeBoostFolder(opts.target, boost, opts.dryRun);
    const parts = [];
    if (boost.css.trim()) parts.push(`${boost.css.length}c CSS`);
    if (boost.js.trim()) parts.push(`${boost.js.length}c JS`);
    if (boost.zaps.length) parts.push(`${boost.zaps.length} zap${boost.zaps.length === 1 ? "" : "s"}`);
    if (boost.font && boost.font !== "default") parts.push(`font:${boost.font}`);
    if (boost.scale !== 100) parts.push(`${boost.scale}%`);
    if (boost.textCase !== "none") parts.push(boost.textCase);
    if (boost.invert) parts.push("invert");
    console.log(
      `  ${opts.dryRun ? "[dry-run]" : "[imported]"} ${boost.name} (${boost.matches[0]}) [${boost.enabled ? "on" : "off"} · ${parts.join(", ")}] -> ${folder}`,
    );
  }

  if (allSkipped.length > 0) {
    console.log("\nSkipped:");
    for (const reason of allSkipped) console.log(`  - ${reason}`);
  }

  console.log("");
  if (opts.dryRun) {
    console.log(`Dry run complete. ${allImports.length} boost(s) would be written. No files were modified.`);
  } else {
    console.log(`Done. Wrote ${allImports.length} boost(s) into ${opts.target}.`);
  }
}

main();
