#!/usr/bin/env node
// Validate subway and media JSON data invariants.
// Exit non-zero if any error-severity violation is found.
// Warnings print but do not affect the exit code.
// Run from any directory: node scripts/validate.mjs [--network]
// --network also sends one HEAD request per unique media URL (Check 13).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const NETWORK_CONCURRENCY = 6;
const NETWORK_TIMEOUT_MS = 10_000;
const NETWORK_RETRY_DELAY_MS = 500;
const NETWORK_USER_AGENT = 'queensbound-api-validate';

const args = process.argv.slice(2);
const unknownArg = args.find((arg) => arg !== '--network');
if (unknownArg !== undefined) {
  console.error(`Unknown argument: ${unknownArg}`);
  console.error('Usage: node scripts/validate.mjs [--network]');
  process.exit(2);
}
const network = args.includes('--network');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const data = {};
const loadFailures = [];
for (const file of [
  'subway-lines.json',
  'subway-stops.json',
  'audio-tracks.json',
  'artworks.json',
  'artists.json',
  'projects.json',
  'stops-to-stations.json',
]) {
  try {
    const parsed = JSON.parse(readFileSync(join(root, file), 'utf8'));
    if (!Array.isArray(parsed)) throw new TypeError('top level is not an array');
    data[file] = parsed;
  } catch (err) {
    loadFailures.push(`${file} could not be loaded: ${err.name}: ${err.message}`.replace(/\s+/g, ' '));
  }
}
if (loadFailures.length > 0) {
  for (const failure of loadFailures) console.error(`  ERROR [global] ${failure}`);
  console.log(`FAILED: ${loadFailures.length} file(s) could not be loaded.`);
  process.exit(1);
}

const stops = data['subway-stops.json'];
const artworks = data['artworks.json'];
const s2s = data['stops-to-stations.json'];
const audioTracks = data['audio-tracks.json'];

// Lines whose violations are surfaced as warnings and do not affect the exit code.
//
// reason: 'heuristic-inapplicable'
//   The geographic monotonicity check is geometrically meaningless for this line
//   (branched topology or missing coordinates). Do NOT fix these — the data is correct
//   for what the line is; removing from this allowlist is wrong.
//
// reason: 'defect-deferred'
//   A real ordering defect exists and is the same class as the 7-line bug, but it is
//   out of scope for this run. Remove from the allowlist when that line is fixed.
//
// The 7 Line is intentionally absent — its violations are errors that gate this run.
const ALLOWLIST = {
  'Air Train': {
    reason: 'heuristic-inapplicable',
    comment:
      'All coordinates are empty strings (placeholder data). ' +
      'Geographic checks cannot apply. Do not fix.',
  },
  'A Line': {
    reason: 'heuristic-inapplicable',
    comment:
      'Line branches at Rockaway Blvd (Lefferts Blvd branch vs. Rockaways). ' +
      'No single ordered array can be geographically monotonic for a branched line. ' +
      'Do not fix.',
  },
  'M Line': {
    reason: 'heuristic-inapplicable',
    comment:
      'Queens stops span two disjoint segments (line exits to Manhattan and re-enters). ' +
      'A single monotonic geographic run is impossible. ' +
      'Also has a real stop-order defect (Seneca Av / Forest Ave swap) deferred to a future run.',
  },
};

// Known broken records, all reason 'defect-deferred': surfaced as warnings until the ticket
// fixes the data. An entry covers one check on one exact set of ids, nothing else on those
// records. An entry that matches no violation is reported so the list cannot go stale.
const DEFERRED = [
  { check: 'empty-media', file: 'audio-tracks.json', ids: [40], ticket: '#4', comment: 'No audio uploaded.' },
  { check: 'empty-media', file: 'audio-tracks.json', ids: [53], ticket: '#4', comment: 'No audio uploaded.' },
  { check: 'duplicate-file', file: 'audio-tracks.json', ids: [6, 9], ticket: '#4', comment: 'Track 6 holds the wrong file.' },
  { check: 'duplicate-file', file: 'audio-tracks.json', ids: [15, 17], ticket: '#4', comment: 'Track 17 holds the wrong file.' },
  { check: 'media-kind', file: 'artworks.json', ids: [8], ticket: '#8', comment: 'artwork_url is an mp3.' },
  { check: 'media-kind', file: 'artworks.json', ids: [9], ticket: '#8', comment: 'artwork_url is an mp3.' },
  { check: 'media-type', file: 'artworks.json', ids: [8], ticket: '#8', comment: 'artwork_url is served as audio.' },
  { check: 'media-type', file: 'artworks.json', ids: [9], ticket: '#8', comment: 'artwork_url is served as audio.' },
  { check: 'media-status', file: 'audio-tracks.json', ids: [12], ticket: '#8', comment: 'File answers 404.' },
];
const NETWORK_CHECKS = new Set(['media-status', 'media-type']);

const DEFLECTION_THRESHOLD_DEG = 120;

const violations = [];
const reproducedDeferrals = new Set();

// Messages echo data values, and CI parses step output line by line (a line starting "::"
// is a runner command), so a line break inside a value must not start a new output line.
const oneLine = (text) => text.replace(/\s*[\n\r\v\f\u0085\u2028\u2029]+\s*/g, ' ');

function record(severity, lineName, message) {
  violations.push({ severity, lineName, message: oneLine(message) });
}

const idsKey = (ids) => ids.toSorted((a, b) => a - b).join(',');

// Record-level violation: a warning when a DEFERRED entry matches check, file and ids exactly.
function recordDefect(check, file, ids, message) {
  const deferral = DEFERRED.find(
    (entry) => entry.check === check && entry.file === file && idsKey(entry.ids) === idsKey(ids),
  );
  if (deferral) reproducedDeferrals.add(deferral);
  violations.push({
    severity: deferral ? 'warn' : 'error',
    lineName: 'global',
    message: oneLine(`[global] ${message}${deferral ? ` [defect-deferred ${deferral.ticket}]` : ''}`),
    deferred: true,
  });
}

function addViolation(lineName, message) {
  record(ALLOWLIST[lineName] ? 'warn' : 'error', lineName, message);
}

const asArray = (value) => (Array.isArray(value) ? value : []);

// Group stops by line, sorted ascending by line_order.
const stopsByLine = new Map();
for (const stop of stops) {
  for (const line of asArray(stop.subway_lines)) {
    if (!stopsByLine.has(line.name)) stopsByLine.set(line.name, []);
    stopsByLine.get(line.name).push(stop);
  }
}
for (const lineStops of stopsByLine.values()) {
  lineStops.sort((a, b) => a.line_order - b.line_order);
}

const artworkIdSet = new Set(artworks.map((a) => a.id));
const stopIdSet = new Set(stops.map((s) => s.id));

// Returns deflection angle in degrees between two direction vectors,
// or null if either vector is zero-length (skips zero-length segments from duplicate coords).
function deflectionDeg(v1, v2) {
  const mag1 = Math.sqrt(v1.dx * v1.dx + v1.dy * v1.dy);
  const mag2 = Math.sqrt(v2.dx * v2.dx + v2.dy * v2.dy);
  if (!mag1 || !mag2) return null;
  const cosTheta = Math.max(-1, Math.min(1, (v1.dx * v2.dx + v1.dy * v2.dy) / (mag1 * mag2)));
  return Math.acos(cosTheta) * (180 / Math.PI);
}

// Per-line checks.
for (const [lineName, lineStops] of stopsByLine) {
  // Check 1: stationId uniqueness per line.
  const seenStationIds = new Map();
  for (const stop of lineStops) {
    if (seenStationIds.has(stop.stationId)) {
      const prev = seenStationIds.get(stop.stationId);
      addViolation(
        lineName,
        `[${lineName}] duplicate stationId ${stop.stationId}: ` +
          `id=${prev.id} "${prev.name}" (line_order ${prev.line_order}) ` +
          `and id=${stop.id} "${stop.name}" (line_order ${stop.line_order})`,
      );
    } else {
      seenStationIds.set(stop.stationId, stop);
    }
  }

  // Check 2: line_order uniqueness per line.
  const seenOrders = new Map();
  for (const stop of lineStops) {
    if (seenOrders.has(stop.line_order)) {
      const prev = seenOrders.get(stop.line_order);
      addViolation(
        lineName,
        `[${lineName}] duplicate line_order ${stop.line_order}: ` +
          `id=${prev.id} "${prev.name}" and id=${stop.id} "${stop.name}"`,
      );
    } else {
      seenOrders.set(stop.line_order, stop);
    }
  }

  // Check 3: no two consecutive stops (by line_order) share identical coordinates.
  for (let i = 0; i < lineStops.length - 1; i++) {
    const a = lineStops[i];
    const b = lineStops[i + 1];
    if (a.latitude === b.latitude && a.longitude === b.longitude) {
      addViolation(
        lineName,
        `[${lineName}] consecutive stops share identical coordinates ` +
          `(${a.latitude}, ${a.longitude}): ` +
          `"${a.name}" (line_order ${a.line_order}) ` +
          `and "${b.name}" (line_order ${b.line_order})`,
      );
    }
  }

  // Check 4: geographic monotonicity.
  // Computes the deflection angle between successive segment direction vectors.
  // A stop that doubles back > DEFLECTION_THRESHOLD_DEG signals a stop-order defect.
  // Zero-length segments (duplicate coords) are skipped to avoid NaN.
  // Threshold 120° separates the 7-line defect (144°/176° pre-fix, 68° post-fix)
  // from the N-line's known-good max curvature (34°).
  if (lineStops.length >= 3) {
    for (let i = 1; i < lineStops.length - 1; i++) {
      const prev = lineStops[i - 1];
      const curr = lineStops[i];
      const next = lineStops[i + 1];
      const v1 = {
        dx: Number(curr.longitude) - Number(prev.longitude),
        dy: Number(curr.latitude) - Number(prev.latitude),
      };
      const v2 = {
        dx: Number(next.longitude) - Number(curr.longitude),
        dy: Number(next.latitude) - Number(curr.latitude),
      };
      const angle = deflectionDeg(v1, v2);
      if (angle !== null && angle > DEFLECTION_THRESHOLD_DEG) {
        addViolation(
          lineName,
          `[${lineName}] geographic hairpin at "${curr.name}" (line_order ${curr.line_order}): ` +
            `${angle.toFixed(1)}° deflection — ` +
            `"${prev.name}" → "${curr.name}" → "${next.name}" ` +
            `(expected ≤${DEFLECTION_THRESHOLD_DEG}°)`,
        );
      }
    }
  }
}

// Check 5: every artwork_id on every stop resolves to a real artwork.
for (const stop of stops) {
  for (const artId of asArray(stop.artwork_ids)) {
    if (!artworkIdSet.has(artId)) {
      record(
        'error',
        'global',
        `[global] stop id=${stop.id} "${stop.name}" references artwork id=${artId} ` +
          `not found in artworks.json`,
      );
    }
  }
}

// Check 6: every stopId in stops-to-stations.json resolves to a real stop.
for (const entry of s2s) {
  const stopId = Number(entry.stopId);
  if (!stopIdSet.has(stopId)) {
    record(
      'error',
      'global',
      `[global] stops-to-stations.json stopId="${entry.stopId}" ` +
        `("${entry.stationName}") does not resolve to any stop in subway-stops.json`,
    );
  }
}

// Check 7: no top-level string value in the media files uses the r2.dev host.
// Never allowlisted — the r2.dev URL is a rate-limited development endpoint.
for (const [filename, records] of [
  ['audio-tracks.json', audioTracks],
  ['artworks.json', artworks],
]) {
  for (const item of records) {
    for (const [key, value] of Object.entries(item)) {
      if (typeof value === 'string' && value.includes('r2.dev')) {
        record(
          'error',
          'global',
          `[global] ${filename} id=${item.id} "${key}" uses the r2.dev host: ${value}`,
        );
      }
    }
  }
}

// Check 8: ids are unique finite numbers and required fields are present, not null and not "".
// An artist no artwork or project references is a placeholder and may have no name.
const REQUIRED = {
  'subway-lines.json': ['name', 'color', 'description'],
  'subway-stops.json': ['name', 'line_order', 'subway_lines', 'artwork_ids'],
  'audio-tracks.json': [
    'artwork_title',
    'project_title',
    'language',
    'title',
    'searchable_code',
    'reader',
    'reader_title',
    'transcript',
  ],
  'artworks.json': ['searchable_id', 'title', 'caption'],
  'artists.json': ['name', 'biography'],
  'projects.json': ['title'],
};
const ARRAY_FIELDS = new Set(['subway_lines', 'artwork_ids']);
const referencedArtistIds = new Set([...artworks, ...data['projects.json']].map((item) => item.artist_id));

for (const [file, keys] of Object.entries(REQUIRED)) {
  const seenIds = new Set();
  const reportedIds = new Set();
  data[file].forEach((item, index) => {
    if (typeof item.id !== 'number' || !Number.isFinite(item.id)) {
      recordDefect(
        'required-field',
        file,
        [item.id],
        `${file} record #${index} has an id that is not a finite number: ${JSON.stringify(item.id)}`,
      );
    } else if (seenIds.has(item.id)) {
      if (!reportedIds.has(item.id)) {
        reportedIds.add(item.id);
        recordDefect('required-field', file, [item.id], `${file} id=${item.id} is used by more than one record`);
      }
    } else {
      seenIds.add(item.id);
    }
    for (const key of keys) {
      if (file === 'artists.json' && key === 'name' && !referencedArtistIds.has(item.id)) continue;
      const value = item[key];
      const missing = value === undefined || value === null || value === '';
      if (missing || (ARRAY_FIELDS.has(key) && !Array.isArray(value))) {
        recordDefect('required-field', file, [item.id], `${file} id=${item.id} is missing required field "${key}"`);
      }
    }
  });
}

// Check 9: references between files resolve, with no type coercion.
// A track with an empty subway_stop_id is not yet placed at a stop; that is allowed.
const idsOf = (file) => new Set(data[file].map((item) => item.id));
const idSets = Object.fromEntries(Object.keys(REQUIRED).map((file) => [file, idsOf(file)]));

function checkReference(file, item, key, value, target) {
  if (!idSets[target].has(value)) {
    recordDefect(
      'reference',
      file,
      [item.id],
      `${file} id=${item.id} "${key}" references ${target} id=${JSON.stringify(value)} which does not exist`,
    );
  }
}

for (const [file, key, target, emptyAllowed] of [
  ['audio-tracks.json', 'artwork_id', 'artworks.json'],
  ['audio-tracks.json', 'project_id', 'projects.json'],
  ['audio-tracks.json', 'subway_stop_id', 'subway-stops.json', true],
  ['artworks.json', 'project_id', 'projects.json'],
  ['artworks.json', 'artist_id', 'artists.json'],
  ['projects.json', 'artist_id', 'artists.json'],
]) {
  for (const item of data[file]) {
    if (emptyAllowed && item[key] === '') continue;
    checkReference(file, item, key, item[key], target);
  }
}
for (const stop of stops) {
  for (const line of asArray(stop.subway_lines)) {
    checkReference('subway-stops.json', stop, 'subway_lines[].id', line.id, 'subway-lines.json');
  }
}

// Check 10: every media value is a non-empty absolute http(s) URL.
// Check 12: its path extension matches its kind. Skipped when Check 10 failed the value.
const MEDIA = [
  { file: 'audio-tracks.json', key: 'file', kind: 'audio', label: 'an audio file', extensions: ['.mp3', '.m4a', '.wav'] },
  {
    file: 'artworks.json',
    key: 'artwork_url',
    kind: 'image',
    label: 'an image file',
    extensions: ['.png', '.jpg', '.jpeg', '.webp'],
  },
];

function parseHttpUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
}

const mediaRefs = [];
for (const { file, key, kind, label, extensions } of MEDIA) {
  for (const item of data[file]) {
    const value = item[key];
    if (value === undefined || value === null || value === '') {
      recordDefect('empty-media', file, [item.id], `${file} id=${item.id} "${key}" is empty`);
      continue;
    }
    const url = parseHttpUrl(value);
    if (!url) {
      recordDefect(
        'empty-media',
        file,
        [item.id],
        `${file} id=${item.id} "${key}" is not an absolute http(s) URL: ${value}`,
      );
      continue;
    }
    mediaRefs.push({ file, key, kind, id: item.id, value });
    const pathname = url.pathname.toLowerCase();
    if (!extensions.some((extension) => pathname.endsWith(extension))) {
      recordDefect(
        'media-kind',
        file,
        [item.id],
        `${file} id=${item.id} "${key}" is not ${label} (${extensions.join(', ')}): ${value}`,
      );
    }
  }
}

// Check 11: no two tracks share a "file". One violation per group, keyed on its sorted ids,
// so a group whose membership changes no longer matches its deferral.
const tracksByFile = new Map();
for (const track of audioTracks) {
  if (typeof track.file !== 'string' || track.file === '') continue;
  if (!tracksByFile.has(track.file)) tracksByFile.set(track.file, []);
  tracksByFile.get(track.file).push(track.id);
}
for (const [url, ids] of tracksByFile) {
  if (ids.length > 1) {
    recordDefect('duplicate-file', 'audio-tracks.json', ids, `audio-tracks.json ids=${idsKey(ids)} share one "file": ${url}`);
  }
}

// Check 13 (--network only): every media URL answers 200 with a content type of its kind.
// One HEAD per unique URL, reported per referencing record. A 4xx other than 429 is an
// answer and is not retried.
async function head(url) {
  for (let attempt = 0; ; attempt++) {
    let result;
    try {
      const response = await fetch(url, {
        method: 'HEAD',
        redirect: 'follow',
        headers: { 'User-Agent': NETWORK_USER_AGENT },
        signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
      });
      result = { status: response.status, contentType: response.headers.get('content-type') };
    } catch (err) {
      const reason = err.cause?.code ?? err.cause?.message ?? err.message ?? err.name;
      result = { reason: String(reason).replace(/\s+/g, ' ').trim() || 'unknown error' };
    }
    const transient = result.reason !== undefined || result.status === 429 || result.status >= 500;
    if (!transient || attempt === 1) return result;
    await sleep(NETWORK_RETRY_DELAY_MS);
  }
}

if (network) {
  const queue = [...new Set(mediaRefs.map((ref) => ref.value))];
  const results = new Map();
  const worker = async () => {
    while (queue.length > 0) {
      const url = queue.shift();
      results.set(url, await head(url));
    }
  };
  await Promise.all(Array.from({ length: NETWORK_CONCURRENCY }, worker));

  for (const { file, key, kind, id, value } of mediaRefs) {
    const { status, contentType, reason } = results.get(value);
    const subject = `${file} id=${id} "${key}"`;
    if (reason !== undefined) {
      recordDefect('media-status', file, [id], `${subject} could not be reached (${reason}): ${value}`);
    } else if (status !== 200) {
      recordDefect('media-status', file, [id], `${subject} answered ${status}, expected 200: ${value}`);
    } else if (!(contentType ?? '').toLowerCase().startsWith(`${kind}/`)) {
      recordDefect(
        'media-type',
        file,
        [id],
        `${subject} is served as ${contentType ?? 'no content-type'}, expected ${kind}/*: ${value}`,
      );
    }
  }
}

// Stale deferrals: an entry no violation matched. An error for offline checks (the data fix
// and the entry's removal land in one commit), a warning for network checks (the media
// bucket changes without a commit).
for (const entry of DEFERRED) {
  if (reproducedDeferrals.has(entry)) continue;
  const isNetworkCheck = NETWORK_CHECKS.has(entry.check);
  if (isNetworkCheck && !network) continue;
  violations.push({
    severity: isNetworkCheck ? 'warn' : 'error',
    lineName: 'global',
    message:
      `deferral ${entry.check} ${entry.file} id=${idsKey(entry.ids)} (${entry.ticket}) ` +
      `no longer reproduces — remove it from DEFERRED`,
    deferred: true,
  });
}

// Print results.
const errors = violations.filter((v) => v.severity === 'error');
const warns = violations.filter((v) => v.severity === 'warn');

const lineWarns = warns.filter((v) => !v.deferred);
const deferredWarns = warns.filter((v) => v.deferred);

if (lineWarns.length > 0) {
  console.log('Warnings (allowlisted lines — do not edit data for these):');
  for (const [lineName, entry] of Object.entries(ALLOWLIST)) {
    const count = lineWarns.filter((w) => w.lineName === lineName).length;
    if (count > 0) {
      console.log(`  ${lineName} [${entry.reason}]: ${entry.comment}`);
    }
  }
  console.log('');
  for (const v of lineWarns) console.log(`  WARN  ${v.message}`);
  console.log('');
}

if (deferredWarns.length > 0) {
  console.log('Deferred defects (known and ticketed — fix under the ticket, then remove the entry from DEFERRED):');
  for (const v of deferredWarns) console.log(`  WARN  ${v.message}`);
  console.log('');
}

if (errors.length > 0) {
  for (const v of errors) console.log(`  ERROR ${v.message}`);
  console.log('');
  console.log(
    `FAILED: ${errors.length} error(s)${warns.length > 0 ? `, ${warns.length} warning(s)` : ''}.`,
  );
  process.exit(1);
} else {
  console.log(
    `OK: 0 errors${warns.length > 0 ? `, ${warns.length} warning(s) on allowlisted lines` : ''}.`,
  );
  process.exit(0);
}
