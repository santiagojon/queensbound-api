// Acceptance tests for #7: media served from the custom domain, r2.dev rejected.
// Acceptance tests for #8 (from "Checks 8-13" down): load guard, record checks, deferrals,
// the --network check against a local server, the CI workflow and the README.
// Run from the repo root: node --test "scripts/*.test.mjs"

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const OLD_HOST = 'pub-b2e02568966e460ebfd99515d9298e80.r2.dev';
const NEW_HOST = 'queensbound-media.jw-santiago.com';
const OLD_AUDIO_URL = `https://${OLD_HOST}/audio/2020/probe.mp3`;
const OLD_IMAGE_URL = `https://${OLD_HOST}/images/probe.png`;
// Warnings the live data prints offline: 13 on allowlisted lines + 6 deferred record defects.
const WARNINGS = 19;
const OK_LINE = `OK: 0 errors, ${WARNINGS} warning(s) on allowlisted lines.`;
const DATA_FILES = [
  'subway-lines.json',
  'subway-stops.json',
  'audio-tracks.json',
  'artworks.json',
  'artists.json',
  'projects.json',
  'stops-to-stations.json',
];

const readRepo = (name) => readFileSync(join(root, name), 'utf8');
const onNewHost = (text) => text.split(OLD_HOST).join(NEW_HOST);
const onOldHost = (text) => text.split(NEW_HOST).join(OLD_HOST);
const byId = (records, id) => records.find((r) => r.id === id);

// Builds a throwaway copy of the repo layout the validator reads, with both media files
// on the new host unless a test overrides a file's text (`files` is keyed by file name).
// `null` omits the file.
function fixture(t, { audioTracks, artworks, files = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qb-validate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(join(root, 'scripts', 'validate.mjs'), join(dir, 'scripts', 'validate.mjs'));
  const overrides = { ...files };
  if (audioTracks !== undefined) overrides['audio-tracks.json'] = audioTracks;
  if (artworks !== undefined) overrides['artworks.json'] = artworks;
  for (const name of DATA_FILES) {
    const text = name in overrides ? overrides[name] : onNewHost(readRepo(name));
    if (text !== null) writeFileSync(join(dir, name), text);
  }
  return dir;
}

// Clean (new-host) records of one media file with `patch` merged into the record `id`.
function withPatchedRecord(name, id, patch) {
  const records = JSON.parse(onNewHost(readRepo(name)));
  Object.assign(byId(records, id), patch);
  return JSON.stringify(records, null, 2);
}

function summarize({ status, stdout, stderr }) {
  const lines = stdout.split('\n');
  return {
    status,
    stderr,
    lines,
    errorLines: lines.filter((l) => l.startsWith('  ERROR ')),
    warnLines: lines.filter((l) => l.startsWith('  WARN ')),
    deferredLines: lines.filter((l) => l.includes('[defect-deferred')),
    lastLine: lines.filter((l) => l !== '').at(-1),
  };
}

function validate(dir, args = []) {
  const res = spawnSync(process.execPath, [join(dir, 'scripts', 'validate.mjs'), ...args], { encoding: 'utf8' });
  return summarize(res);
}

function r2DevStringCount(text) {
  return JSON.parse(text)
    .flatMap((record) => Object.values(record))
    .filter((v) => typeof v === 'string' && v.includes('r2.dev')).length;
}

function urlsOffHost(name, key) {
  return JSON.parse(readRepo(name))
    .map((record) => record[key])
    .filter((v) => v !== '' && !v.startsWith(`https://${NEW_HOST}/`));
}

// --- Validator: Check 7 -------------------------------------------------------------------

test('validator exits 0 with the existing OK line when no value in either media file contains r2.dev', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('an r2.dev URL in an audio track "file" is one ERROR line naming file, id and key, and exits 1', (t) => {
  const dir = fixture(t, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: OLD_AUDIO_URL }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" uses the r2.dev host: ${OLD_AUDIO_URL}`,
  ]);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('an r2.dev URL in an artwork "artwork_url" is one ERROR line naming file, id and key, and exits 1', (t) => {
  const dir = fixture(t, {
    artworks: withPatchedRecord('artworks.json', 1, { artwork_url: OLD_IMAGE_URL }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] artworks.json id=1 "artwork_url" uses the r2.dev host: ${OLD_IMAGE_URL}`,
  ]);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('r2.dev in a top-level string field other than "file" / "artwork_url" is also an error', (t) => {
  const dir = fixture(t, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { preview_url: OLD_AUDIO_URL }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "preview_url" uses the r2.dev host: ${OLD_AUDIO_URL}`,
  ]);
  assert.equal(run.status, 1);
});

test('offending values in both files are reported one ERROR line each and counted in the FAILED line', (t) => {
  const dir = fixture(t, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: OLD_AUDIO_URL }),
    artworks: withPatchedRecord('artworks.json', 1, { artwork_url: OLD_IMAGE_URL }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines.toSorted(), [
    `  ERROR [global] artworks.json id=1 "artwork_url" uses the r2.dev host: ${OLD_IMAGE_URL}`,
    `  ERROR [global] audio-tracks.json id=2 "file" uses the r2.dev host: ${OLD_AUDIO_URL}`,
  ]);
  assert.equal(run.lastLine, `FAILED: 2 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('empty-string and non-string values are ignored: only the top-level r2.dev string is reported', (t) => {
  const dir = fixture(t, {
    audioTracks: withPatchedRecord('audio-tracks.json', 40, {
      file: '',
      sources: [OLD_AUDIO_URL],
      meta: { mirror: OLD_AUDIO_URL },
      title: `mirror at ${OLD_HOST}`,
    }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=40 "title" uses the r2.dev host: mirror at ${OLD_HOST}`,
  ]);
  assert.equal(run.status, 1);
});

test('data still entirely on the old host fails with one error per r2.dev value across both files', (t) => {
  const audioTracks = onOldHost(readRepo('audio-tracks.json'));
  const artworks = onOldHost(readRepo('artworks.json'));
  const expected = r2DevStringCount(audioTracks) + r2DevStringCount(artworks);
  const dir = fixture(t, { audioTracks, artworks });

  const run = validate(dir);

  assert.equal(expected, 122);
  assert.equal(run.errorLines.length, 122);
  assert.equal(run.lastLine, `FAILED: 122 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a missing audio-tracks.json makes the validator throw and exit non-zero', (t) => {
  const dir = fixture(t, { audioTracks: null });

  const run = validate(dir);

  assert.match(run.stderr, /ENOENT.*audio-tracks\.json/);
  assert.notEqual(run.status, 0);
});

test('an unparseable audio-tracks.json makes the validator throw and exit non-zero', (t) => {
  const dir = fixture(t, { audioTracks: '[{"id": 1,' });

  const run = validate(dir);

  assert.match(run.stderr, /SyntaxError/);
  assert.notEqual(run.status, 0);
});

// --- Published data and docs --------------------------------------------------------------

test('audio-tracks.json: every non-empty "file" is on the custom domain and r2.dev appears nowhere', () => {
  const text = readRepo('audio-tracks.json');

  assert.deepEqual(urlsOffHost('audio-tracks.json', 'file'), []);
  assert.equal(text.includes('r2.dev'), false);
});

test('artworks.json: every non-empty "artwork_url" is on the custom domain and r2.dev appears nowhere', () => {
  const text = readRepo('artworks.json');

  assert.deepEqual(urlsOffHost('artworks.json', 'artwork_url'), []);
  assert.equal(text.includes('r2.dev'), false);
});

test('README.md documents the audio and image URL patterns on the custom domain', () => {
  const readme = readRepo('README.md');

  assert.equal(readme.includes(`https://${NEW_HOST}/audio/<year>/<filename>.mp3`), true);
  assert.equal(readme.includes(`https://${NEW_HOST}/images/<filename>.png`), true);
  assert.equal(readme.includes('r2.dev'), false);
});

// --- Green-pass additions (spec Edge Cases) -----------------------------------------------

test('multi-paragraph transcript prose mentioning r2.dev is one ERROR and FAILED stays the last line', (t) => {
  const transcript = `First stanza.\r\n\r\nMirrored at ${OLD_HOST} for now.\r\n\r\nLast stanza.`;
  const dir = fixture(t, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { transcript }),
  });

  const run = validate(dir);

  assert.equal(run.errorLines.length, 1);
  assert.equal(
    run.errorLines[0].startsWith('  ERROR [global] audio-tracks.json id=2 "transcript" uses the r2.dev host: First stanza.'),
    true,
  );
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('in artworks.json a non-URL string key is reported while null, number and boolean values are ignored', (t) => {
  const dir = fixture(t, {
    artworks: withPatchedRecord('artworks.json', 8, {
      caption: `see ${OLD_HOST}`,
      mirror: null,
      mirror_count: 2,
      mirrored: true,
    }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] artworks.json id=8 "caption" uses the r2.dev host: see ${OLD_HOST}`,
  ]);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

// ===========================================================================================
// #8 — Checks 8-13, load guard, deferrals, --network, workflow, README
// ===========================================================================================

const NETWORK_WARNINGS = WARNINGS + 3;
const OK_NETWORK_LINE = `OK: 0 errors, ${NETWORK_WARNINGS} warning(s) on allowlisted lines.`;
const STALE_SUFFIX = 'no longer reproduces — remove it from DEFERRED';
const DEFERRED_HEADER =
  'Deferred defects (known and ticketed — fix under the ticket, then remove the entry from DEFERRED):';
const UNUSED_AUDIO_URL = `https://${NEW_HOST}/audio/2020/probe.mp3`;
const UNUSED_IMAGE_URL = `https://${NEW_HOST}/images/probe.png`;

const repoRecord = (name, id) => byId(JSON.parse(readRepo(name)), id);
const readRepoOrEmpty = (name) => (existsSync(join(root, name)) ? readRepo(name) : '');
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Clean records of one file with `key` removed from the record `id`.
function withoutKey(name, id, key) {
  const records = JSON.parse(onNewHost(readRepo(name)));
  delete byId(records, id)[key];
  return JSON.stringify(records, null, 2);
}

// Clean records of one file with more records appended.
function withExtraRecords(name, extra) {
  return JSON.stringify([...JSON.parse(onNewHost(readRepo(name))), ...extra], null, 2);
}

const withExtraRecord = (name, record) => withExtraRecords(name, [record]);

function assertLoadFailure(run, stderrLine) {
  assert.match(run.stderr, stderrLine);
  assert.equal(run.lastLine, 'FAILED: 1 file(s) could not be loaded.');
  assert.deepEqual(run.warnLines, []);
  assert.equal(run.status, 1);
}

// --- Live data: every known defect is a deferred warning ------------------------------------

test('live data offline exits 0 with 19 warnings, 6 of them deferred defects, and nothing about the network checks', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  assert.equal(run.deferredLines.length, 6);
  assert.deepEqual(run.lines.filter((l) => l.includes('media-status') || l.includes('media-type')), []);
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('deferred warnings print in their own headed block after the allowlisted-line warnings', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  const header = run.lines.indexOf(DEFERRED_HEADER);
  const lastLineWarning = run.lines.findLastIndex((l) => l.startsWith('  WARN  [Air Train]'));
  const firstDeferred = run.lines.findIndex((l) => l.includes('[defect-deferred'));
  assert.notEqual(header, -1);
  assert.equal(lastLineWarning < header, true);
  assert.equal(header < firstDeferred, true);
});

test('the #4 defects (empty "file" on tracks 40 and 53, shared "file" on 6+9 and 15+17) are four WARN lines tagged #4', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => l.endsWith('[defect-deferred #4]')).toSorted(), [
    `  WARN  [global] audio-tracks.json id=40 "file" is empty [defect-deferred #4]`,
    `  WARN  [global] audio-tracks.json id=53 "file" is empty [defect-deferred #4]`,
    `  WARN  [global] audio-tracks.json ids=15,17 share one "file": ${repoRecord('audio-tracks.json', 15).file} [defect-deferred #4]`,
    `  WARN  [global] audio-tracks.json ids=6,9 share one "file": ${repoRecord('audio-tracks.json', 6).file} [defect-deferred #4]`,
  ]);
});

test('the mp3 "artwork_url" on artworks 8 and 9 is two media-kind WARN lines tagged #8', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => l.endsWith('[defect-deferred #8]')).toSorted(), [
    `  WARN  [global] artworks.json id=8 "artwork_url" is not an image file (.png, .jpg, .jpeg, .webp): ${repoRecord('artworks.json', 8).artwork_url} [defect-deferred #8]`,
    `  WARN  [global] artworks.json id=9 "artwork_url" is not an image file (.png, .jpg, .jpeg, .webp): ${repoRecord('artworks.json', 9).artwork_url} [defect-deferred #8]`,
  ]);
});

test('live data passes without a line naming placeholder artists 63, 64 or 65 and without any mention of #12', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => /artists\.json id=(63|64|65)\b/.test(l)), []);
  assert.deepEqual(run.lines.filter((l) => l.includes('#12')), []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('live data passes without a line about the fractional stop id 74.5, including its "74.5" entry in stops-to-stations.json', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => l.includes('74.5')), []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

// --- Load guard ---------------------------------------------------------------------------

test('a missing subway-lines.json is one stderr line naming it, a FAILED load line, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'subway-lines.json': null } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] subway-lines\.json could not be loaded: Error: ENOENT/m);
});

test('an unparseable subway-lines.json is one stderr line naming it, a FAILED load line, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'subway-lines.json': '[{"id": 1,' } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] subway-lines\.json could not be loaded: SyntaxError: /m);
});

test('a subway-lines.json whose top level is an object is rejected as not an array, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'subway-lines.json': '{"lines": []}' } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] subway-lines\.json could not be loaded: TypeError: top level is not an array$/m);
});

test('a missing artists.json is one stderr line naming it, a FAILED load line, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'artists.json': null } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] artists\.json could not be loaded: Error: ENOENT/m);
});

test('an unparseable artists.json is one stderr line naming it, a FAILED load line, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'artists.json': '[{"id": 1,' } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] artists\.json could not be loaded: SyntaxError: /m);
});

test('an artists.json whose top level is an object is rejected as not an array, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'artists.json': '{"artists": []}' } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] artists\.json could not be loaded: TypeError: top level is not an array$/m);
});

test('a missing projects.json is one stderr line naming it, a FAILED load line, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'projects.json': null } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] projects\.json could not be loaded: Error: ENOENT/m);
});

test('an unparseable projects.json is one stderr line naming it, a FAILED load line, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'projects.json': '[{"id": 1,' } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] projects\.json could not be loaded: SyntaxError: /m);
});

test('a projects.json whose top level is null is rejected as not an array, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'projects.json': 'null' } });

  const run = validate(dir);

  assertLoadFailure(run, /^  ERROR \[global\] projects\.json could not be loaded: TypeError: top level is not an array$/m);
});

test('two files that cannot be loaded are reported one stderr line each and counted in the FAILED load line', (t) => {
  const dir = fixture(t, { files: { 'artists.json': null, 'projects.json': '{}' } });

  const run = validate(dir);

  assert.equal(run.stderr.split('\n').filter((l) => l.startsWith('  ERROR [global] ')).length, 2);
  assert.match(run.stderr, /^  ERROR \[global\] artists\.json could not be loaded: Error: ENOENT/m);
  assert.match(run.stderr, /^  ERROR \[global\] projects\.json could not be loaded: TypeError: top level is not an array$/m);
  assert.equal(run.lastLine, 'FAILED: 2 file(s) could not be loaded.');
  assert.equal(run.status, 1);
});

// --- Check 8: required fields and ids -------------------------------------------------------

test('a track with no "reader" key is one ERROR naming the missing required field, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withoutKey('audio-tracks.json', 2, 'reader') });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] audio-tracks.json id=2 is missing required field "reader"']);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('an artwork whose "caption" is null is one ERROR naming the missing required field, and exits 1', (t) => {
  const dir = fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { caption: null }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artworks.json id=1 is missing required field "caption"']);
  assert.equal(run.status, 1);
});

test('a subway line whose "color" is an empty string is one ERROR naming the missing required field, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'subway-lines.json': withPatchedRecord('subway-lines.json', 1, { color: '' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] subway-lines.json id=1 is missing required field "color"']);
  assert.equal(run.status, 1);
});

test('a subway stop whose "name" is an empty string is one ERROR naming the missing required field, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'subway-stops.json': withPatchedRecord('subway-stops.json', 72, { name: '' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] subway-stops.json id=72 is missing required field "name"']);
  assert.equal(run.status, 1);
});

test('a non-placeholder artist whose "biography" is null is one ERROR naming the missing required field, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withPatchedRecord('artists.json', 1, { biography: null }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=1 is missing required field "biography"']);
  assert.equal(run.status, 1);
});

test('a project with no "title" key is one ERROR naming the missing required field, and exits 1', (t) => {
  const dir = fixture(t, { files: { 'projects.json': withoutKey('projects.json', 2, 'title') } });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] projects.json id=2 is missing required field "title"']);
  assert.equal(run.status, 1);
});

test('a record whose id is the string "66" is one ERROR quoting the id as JSON and saying it is not a finite number, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecord('artists.json', { id: '66', name: 'Probe', biography: 'Probe.' }) },
  });

  const run = validate(dir);

  assert.equal(run.errorLines.length, 1);
  assert.match(run.errorLines[0], /^  ERROR \[global\] artists\.json record #\d+ has an id that is not a finite number: "66"$/);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a record whose id is null is one not-a-finite-number ERROR, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecord('artists.json', { id: null, name: 'Probe', biography: 'Probe.' }) },
  });

  const run = validate(dir);

  assert.equal(run.errorLines.length, 1);
  assert.match(run.errorLines[0], /^  ERROR \[global\] artists\.json record #\d+ has an id that is not a finite number: null$/);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a record whose id is the boolean true is one not-a-finite-number ERROR, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecord('artists.json', { id: true, name: 'Probe', biography: 'Probe.' }) },
  });

  const run = validate(dir);

  assert.equal(run.errorLines.length, 1);
  assert.match(run.errorLines[0], /^  ERROR \[global\] artists\.json record #\d+ has an id that is not a finite number: true$/);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a record with no id key is one not-a-finite-number ERROR, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecord('artists.json', { name: 'Probe', biography: 'Probe.' }) },
  });

  const run = validate(dir);

  assert.equal(run.errorLines.length, 1);
  assert.match(run.errorLines[0], /^  ERROR \[global\] artists\.json record #\d+ has an id that is not a finite number: .*$/);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a record appended with the fresh fractional id 66.5 is accepted: no error, same warning count, exit 0', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecord('artists.json', { id: 66.5, name: 'Probe', biography: 'Probe.' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('two records sharing the fractional id 74.5 in one file are one ERROR naming the id, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecords('artists.json', [
      { id: 74.5, name: 'Probe', biography: 'Probe.' },
      { id: 74.5, name: 'Probe Two', biography: 'Probe.' },
    ]) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=74.5 is used by more than one record']);
  assert.equal(run.status, 1);
});

// --- Check 8: artist "name" is required only on a referenced artist --------------------------

test('an artwork "artist_id" pointing at empty-name artist 63 is exactly one missing-"name" ERROR on the artist, and exits 1', (t) => {
  const dir = fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { artist_id: 63 }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=63 is missing required field "name"']);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a project "artist_id" pointing at empty-name artist 63 is exactly one missing-"name" ERROR on the artist, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'projects.json': withPatchedRecord('projects.json', 2, { artist_id: 63 }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=63 is missing required field "name"']);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('two artworks pointing at empty-name artist 63 are still one missing-"name" ERROR, not one per reference', (t) => {
  const records = JSON.parse(onNewHost(readRepo('artworks.json')));
  byId(records, 1).artist_id = 63;
  byId(records, 2).artist_id = 63;
  const dir = fixture(t, { artworks: JSON.stringify(records, null, 2) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=63 is missing required field "name"']);
  assert.equal(run.status, 1);
});

test('emptying the "name" of artist 1, which live artworks reference, is one missing-"name" ERROR, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withPatchedRecord('artists.json', 1, { name: '' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=1 is missing required field "name"']);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('an unreferenced placeholder artist whose "name" is null prints no line: same warning count, exit 0', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withPatchedRecord('artists.json', 63, { name: null }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => l.includes('artists.json id=63')), []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('an unreferenced placeholder artist with no "name" key prints no line: same warning count, exit 0', (t) => {
  const dir = fixture(t, { files: { 'artists.json': withoutKey('artists.json', 63, 'name') } });

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => l.includes('artists.json id=63')), []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('emptying the "biography" of unreferenced placeholder artist 63 is one ERROR: only "name" is conditional', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withPatchedRecord('artists.json', 63, { biography: '' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=63 is missing required field "biography"']);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('two records sharing id 1 in one file are one ERROR naming the id, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecord('artists.json', { id: 1, name: 'Probe', biography: 'Probe.' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artists.json id=1 is used by more than one record']);
  assert.equal(run.status, 1);
});

// --- Check 9: references --------------------------------------------------------------------

test('a track "artwork_id" with no matching artwork is one ERROR naming both files and the id, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { artwork_id: 9999 }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=2 "artwork_id" references artworks.json id=9999 which does not exist',
  ]);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a track "project_id" with no matching project is one ERROR naming both files and the id, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { project_id: 9999 }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=2 "project_id" references projects.json id=9999 which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('a track "subway_stop_id" with no matching stop is one ERROR naming both files and the id, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { subway_stop_id: 9999 }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=2 "subway_stop_id" references subway-stops.json id=9999 which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('a track "subway_stop_id" holding an existing stop id as the string "72" is not coerced: one ERROR quoting "72"', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { subway_stop_id: '72' }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=2 "subway_stop_id" references subway-stops.json id="72" which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('an artwork "project_id" with no matching project is one ERROR naming both files and the id, and exits 1', (t) => {
  const dir = fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { project_id: 9999 }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] artworks.json id=1 "project_id" references projects.json id=9999 which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('an artwork "artist_id" with no matching artist is one ERROR naming both files and the id, and exits 1', (t) => {
  const dir = fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { artist_id: 9999 }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] artworks.json id=1 "artist_id" references artists.json id=9999 which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('a project "artist_id" with no matching artist is one ERROR naming both files and the id, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'projects.json': withPatchedRecord('projects.json', 2, { artist_id: 9999 }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] projects.json id=2 "artist_id" references artists.json id=9999 which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('a stop whose "subway_lines" entry has an id with no matching line is one ERROR naming both files and the id, and exits 1', (t) => {
  const dir = fixture(t, {
    files: {
      'subway-stops.json': withPatchedRecord('subway-stops.json', 72, {
        subway_lines: [{ id: 9999, name: 'F Line', color: '#ff6319' }],
      }),
    },
  });

  const run = validate(dir);

  assert.equal(run.errorLines.length, 1);
  assert.match(
    run.errorLines[0],
    /^  ERROR \[global\] subway-stops\.json id=72 "subway_lines[^"]*" references subway-lines\.json id=9999 which does not exist$/,
  );
  assert.equal(run.status, 1);
});

test('track 19 pointing at stop 74.5 as the string "74.5" is not coerced: one ERROR quoting "74.5"', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 19, { subway_stop_id: '74.5' }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=19 "subway_stop_id" references subway-stops.json id="74.5" which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('a track "subway_stop_id" of null is not the unplaced state: one ERROR quoting null, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { subway_stop_id: null }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=2 "subway_stop_id" references subway-stops.json id=null which does not exist',
  ]);
  assert.equal(run.status, 1);
});

test('the seven live tracks with an empty "subway_stop_id" (not yet placed at a stop) print no line about it: no error, warning or deferral', (t) => {
  const dir = fixture(t);

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => l.includes('"subway_stop_id"')), []);
  assert.deepEqual(run.lines.filter((l) => l.includes('deferral reference')), []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('emptying the "subway_stop_id" of a placed track is allowed: no new line, same warning count, exit 0', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { subway_stop_id: '' }) });

  const run = validate(dir);

  assert.deepEqual(run.lines.filter((l) => l.includes('"subway_stop_id"')), []);
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('a not-yet-placed track (empty "subway_stop_id") given a stop id that does not exist is one ERROR, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 44, { subway_stop_id: 9999 }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=44 "subway_stop_id" references subway-stops.json id=9999 which does not exist',
  ]);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

// --- Check 10: empty / non-URL media --------------------------------------------------------

test('an empty "file" on a track with no deferral is one ERROR, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: '' }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] audio-tracks.json id=2 "file" is empty']);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('an empty "artwork_url" is one ERROR, and exits 1', (t) => {
  const dir = fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { artwork_url: '' }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] artworks.json id=1 "artwork_url" is empty']);
  assert.equal(run.status, 1);
});

test('a relative path as a track "file" is one not-an-absolute-URL ERROR with no second media-kind error', (t) => {
  const dir = fixture(t, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: 'audio/2020/probe.png' }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=2 "file" is not an absolute http(s) URL: audio/2020/probe.png',
  ]);
  assert.equal(run.status, 1);
});

test('an ftp: URL as an "artwork_url" is one not-an-absolute-http(s)-URL ERROR, and exits 1', (t) => {
  const dir = fixture(t, {
    artworks: withPatchedRecord('artworks.json', 1, { artwork_url: 'ftp://example.invalid/images/probe.png' }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] artworks.json id=1 "artwork_url" is not an absolute http(s) URL: ftp://example.invalid/images/probe.png',
  ]);
  assert.equal(run.status, 1);
});

// --- Check 11: duplicate file ---------------------------------------------------------------

test('two tracks newly sharing one "file" are one ERROR naming both ids in order and the URL, and exits 1', (t) => {
  const sharedUrl = repoRecord('audio-tracks.json', 3).file;
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: sharedUrl }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [`  ERROR [global] audio-tracks.json ids=2,3 share one "file": ${sharedUrl}`]);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a third track joining the deferred 6+9 group is an ERROR for the 2,6,9 group plus a stale ERROR for the 6+9 deferral', (t) => {
  const sharedUrl = repoRecord('audio-tracks.json', 6).file;
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: sharedUrl }) });

  const run = validate(dir);

  const groupError = `  ERROR [global] audio-tracks.json ids=2,6,9 share one "file": ${sharedUrl}`;
  const staleErrors = run.errorLines.filter((l) => l !== groupError);
  assert.equal(run.errorLines.includes(groupError), true);
  assert.equal(staleErrors.length, 1);
  assert.match(
    staleErrors[0],
    /^  ERROR .*deferral duplicate-file audio-tracks\.json id=\[?6, ?9\]? \(#4\) no longer reproduces — remove it from DEFERRED$/,
  );
  assert.equal(run.lastLine, `FAILED: 2 error(s), ${WARNINGS - 1} warning(s).`);
  assert.equal(run.status, 1);
});

// --- Check 12: media kind -------------------------------------------------------------------

test('an mp3 as the "artwork_url" of an artwork with no deferral is one not-an-image ERROR, and exits 1', (t) => {
  const dir = fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { artwork_url: UNUSED_AUDIO_URL }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] artworks.json id=1 "artwork_url" is not an image file (.png, .jpg, .jpeg, .webp): ${UNUSED_AUDIO_URL}`,
  ]);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a png as a track "file" is one not-an-audio-file ERROR, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: UNUSED_IMAGE_URL }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" is not an audio file (.mp3, .m4a, .wav): ${UNUSED_IMAGE_URL}`,
  ]);
  assert.equal(run.status, 1);
});

test('an upper-case extension followed by a query string is still read as audio: no error, exit 0', (t) => {
  const dir = fixture(t, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, {
      file: `https://${NEW_HOST}/audio/2020/Probe%20Poem.MP3?v=2`,
    }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('an image extension that appears only in the query string does not make an mp3 an image: one ERROR', (t) => {
  const url = `https://${NEW_HOST}/audio/2020/probe.mp3?thumb=cover.png`;
  const dir = fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { artwork_url: url }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] artworks.json id=1 "artwork_url" is not an image file (.png, .jpg, .jpeg, .webp): ${url}`,
  ]);
  assert.equal(run.status, 1);
});

// --- Deferrals ------------------------------------------------------------------------------

test('a deferred track that gains a different defect keeps its deferred warnings and adds one ERROR for the new defect', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 40, { title: '' }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] audio-tracks.json id=40 is missing required field "title"']);
  assert.equal(run.deferredLines.includes('  WARN  [global] audio-tracks.json id=40 "file" is empty [defect-deferred #4]'), true);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('giving deferred track 40 a valid unique "file" is one stale-deferral ERROR telling the editor to remove the entry, and exits 1', (t) => {
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 40, { file: UNUSED_AUDIO_URL }) });

  const run = validate(dir);

  assert.equal(run.errorLines.length, 1);
  assert.match(
    run.errorLines[0],
    /^  ERROR .*deferral empty-media audio-tracks\.json id=\[?40\]? \(#4\) no longer reproduces — remove it from DEFERRED$/,
  );
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS - 1} warning(s).`);
  assert.equal(run.status, 1);
});

// --- Command line ---------------------------------------------------------------------------

test('an unknown argument prints the argument and the usage line on stderr, exits 2 and runs no checks', (t) => {
  const dir = fixture(t);

  const run = validate(dir, ['--bogus']);

  assert.equal(run.stderr.includes('Unknown argument: --bogus'), true);
  assert.equal(run.stderr.includes('Usage: node scripts/validate.mjs [--network]'), true);
  assert.deepEqual(run.lines.filter((l) => /^(OK:|FAILED:|  WARN |  ERROR )/.test(l)), []);
  assert.equal(run.status, 2);
});

// --- Check 13: --network, against a local server ------------------------------------------

const NOT_FOUND = { status: 404, type: 'text/plain;charset=UTF-8' };
const UNAVAILABLE = { status: 503, type: 'text/plain' };
const RATE_LIMITED = { status: 429, type: 'text/plain' };
const DROPPED = { drop: true };
const servedAs = (type) => ({ status: 200, type });

// The path a media value is requested at once the fixture points the media host at the server.
function mediaPath(name, id, key) {
  const url = new URL(repoRecord(name, id)[key]);
  return url.pathname + url.search;
}

const TRACK_2_PATH = mediaPath('audio-tracks.json', 2, 'file');
const TRACK_12_PATH = mediaPath('audio-tracks.json', 12, 'file');
const SHARED_IMAGE_PATH = mediaPath('artworks.json', 1, 'artwork_url');
// What the real host answers today: everything 200 with a type matching its extension,
// except track 12, which is a 404.
const TODAY = { [TRACK_12_PATH]: [NOT_FOUND] };

// A media host on 127.0.0.1. `routes` maps a request path to the responses it gives on its
// first, second, ... request (the last one repeats). Any other path answers 200 with the
// content type of its extension.
async function mediaServer(t, routes = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const attempt = requests.filter((r) => r.path === req.url).length;
    requests.push({ method: req.method, path: req.url, userAgent: req.headers['user-agent'] });
    const scripted = routes[req.url];
    const response = scripted ? scripted[Math.min(attempt, scripted.length - 1)] : {};
    if (response.drop) {
      req.socket.destroy();
      return;
    }
    const type = 'type' in response ? response.type : req.url.includes('.png') ? 'image/png' : 'audio/mpeg';
    res.writeHead(response.status ?? 200, type === null ? {} : { 'Content-Type': type });
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    requests,
    requestsFor: (path) => requests.filter((r) => r.path === path),
    urlOf: (path) => `${origin}${path}`,
  };
}

// A port on 127.0.0.1 nothing is listening on.
async function closedOrigin() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

// The live data with the media host pointed at `origin`. `audioTracks` overrides the tracks
// text before the rewrite.
function networkFixture(t, origin, { audioTracks = readRepo('audio-tracks.json') } = {}) {
  const onServer = (text) => text.split(`https://${NEW_HOST}`).join(origin);
  return fixture(t, { audioTracks: onServer(audioTracks), artworks: onServer(readRepo('artworks.json')) });
}

function uniqueMediaPaths() {
  const values = [
    ...JSON.parse(readRepo('audio-tracks.json')).map((track) => track.file),
    ...JSON.parse(readRepo('artworks.json')).map((artwork) => artwork.artwork_url),
  ].filter((value) => value !== '');
  return [...new Set(values.map((value) => new URL(value).pathname + new URL(value).search))];
}

// spawnSync would block the event loop the in-process media server runs on.
function validateAsync(dir, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(dir, 'scripts', 'validate.mjs'), ...args]);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (status) => resolve(summarize({ status, stdout, stderr })));
  });
}

test('without --network no request reaches the media host and the offline result is unchanged', async (t) => {
  const server = await mediaServer(t, TODAY);
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir);

  assert.deepEqual(server.requests, []);
  assert.equal(run.lastLine, OK_LINE);
  assert.equal(run.status, 0);
});

test('--network sends exactly one HEAD per unique media URL (59), never a GET, as queensbound-api-validate', async (t) => {
  const server = await mediaServer(t, TODAY);
  const dir = networkFixture(t, server.origin);

  await validateAsync(dir, ['--network']);

  assert.equal(uniqueMediaPaths().length, 59);
  assert.deepEqual(server.requests.map((r) => r.path).toSorted(), uniqueMediaPaths().toSorted());
  assert.deepEqual([...new Set(server.requests.map((r) => r.method))], ['HEAD']);
  assert.deepEqual([...new Set(server.requests.map((r) => r.userAgent))], ['queensbound-api-validate']);
});

test('--network against today\'s host state exits 0 with 22 warnings: track 12\'s 404 is a deferred WARN tagged #8', async (t) => {
  const server = await mediaServer(t, TODAY);
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.equal(
    run.warnLines.includes(
      `  WARN  [global] audio-tracks.json id=12 "file" answered 404, expected 200: ${server.urlOf(TRACK_12_PATH)} [defect-deferred #8]`,
    ),
    true,
  );
  assert.deepEqual(run.lines.filter((l) => l.includes(STALE_SUFFIX)), []);
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_NETWORK_LINE);
  assert.equal(run.status, 0);
});

test('--network: the mp3 served as audio/mpeg behind artworks 8 and 9 is two deferred media-type WARN lines, while track 8 using the same URL as its "file" is not reported', async (t) => {
  const server = await mediaServer(t, TODAY);
  const dir = networkFixture(t, server.origin);
  const mp3Path = mediaPath('artworks.json', 8, 'artwork_url');

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.lines.filter((l) => l.includes(' is served as ')).toSorted(), [
    `  WARN  [global] artworks.json id=8 "artwork_url" is served as audio/mpeg, expected image/*: ${server.urlOf(mp3Path)} [defect-deferred #8]`,
    `  WARN  [global] artworks.json id=9 "artwork_url" is served as audio/mpeg, expected image/*: ${server.urlOf(mp3Path)} [defect-deferred #8]`,
  ]);
  assert.equal(server.requestsFor(mp3Path).length, 1);
});

test('--network: when track 12 answers 200 its deferral is reported stale as a WARN without the deferred suffix, and the run still exits 0', async (t) => {
  const server = await mediaServer(t);
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  const staleLines = run.lines.filter((l) => l.includes(STALE_SUFFIX));
  assert.equal(staleLines.length, 1);
  assert.match(
    staleLines[0],
    /^  WARN  .*deferral media-status audio-tracks\.json id=\[?12\]? \(#8\) no longer reproduces — remove it from DEFERRED$/,
  );
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_NETWORK_LINE);
  assert.equal(run.status, 0);
});

test('--network: a 404 on a track with no deferral is one ERROR naming the status and URL, exits 1, and is not retried', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [NOT_FOUND] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" answered 404, expected 200: ${server.urlOf(TRACK_2_PATH)}`,
  ]);
  assert.equal(server.requestsFor(TRACK_2_PATH).length, 1);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${NETWORK_WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('--network: a 503 followed by a 200 on the retry passes after exactly two requests', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [UNAVAILABLE, servedAs('audio/mpeg')] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.equal(server.requestsFor(TRACK_2_PATH).length, 2);
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_NETWORK_LINE);
  assert.equal(run.status, 0);
});

test('--network: a 429 followed by a 200 on the retry passes after exactly two requests', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [RATE_LIMITED, servedAs('audio/mpeg')] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.equal(server.requestsFor(TRACK_2_PATH).length, 2);
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.status, 0);
});

test('--network: a 503 on both attempts is one ERROR naming the status, after exactly two requests, and exits 1', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [UNAVAILABLE] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" answered 503, expected 200: ${server.urlOf(TRACK_2_PATH)}`,
  ]);
  assert.equal(server.requestsFor(TRACK_2_PATH).length, 2);
  assert.equal(run.status, 1);
});

test('--network: a track "file" answering 200 as text/html is one media-type ERROR, and exits 1', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [servedAs('text/html')] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" is served as text/html, expected audio/*: ${server.urlOf(TRACK_2_PATH)}`,
  ]);
  assert.equal(run.status, 1);
});

test('--network: a track "file" answering 200 with no Content-Type is one media-type ERROR saying "no content-type", and exits 1', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [servedAs(null)] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" is served as no content-type, expected audio/*: ${server.urlOf(TRACK_2_PATH)}`,
  ]);
  assert.equal(run.status, 1);
});

test('--network: a content type with parameters is matched by its prefix: audio/mpeg; charset=binary passes', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [servedAs('audio/mpeg; charset=binary')] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_NETWORK_LINE);
  assert.equal(run.status, 0);
});

test('--network: a URL on a closed port is one single-line "could not be reached" ERROR naming the URL, and exits 1', async (t) => {
  const server = await mediaServer(t, TODAY);
  const deadUrl = `${await closedOrigin()}/audio/2020/probe.mp3`;
  const dir = networkFixture(t, server.origin, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: deadUrl }),
  });

  const run = await validateAsync(dir, ['--network']);

  assert.equal(run.errorLines.length, 1);
  assert.match(
    run.errorLines[0],
    new RegExp(`^  ERROR \\[global\\] audio-tracks\\.json id=2 "file" could not be reached \\(.+\\): ${escapeRegExp(deadUrl)}$`),
  );
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${NETWORK_WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('--network: a connection dropped on both attempts is a "could not be reached" ERROR after exactly two requests', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [DROPPED] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.equal(run.errorLines.length, 1);
  assert.match(
    run.errorLines[0],
    new RegExp(`^  ERROR \\[global\\] audio-tracks\\.json id=2 "file" could not be reached \\(.+\\): ${escapeRegExp(server.urlOf(TRACK_2_PATH))}$`),
  );
  assert.equal(server.requestsFor(TRACK_2_PATH).length, 2);
  assert.equal(run.status, 1);
});

test('--network: a connection dropped once and answered on the retry passes after exactly two requests', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [DROPPED, servedAs('audio/mpeg')] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.equal(server.requestsFor(TRACK_2_PATH).length, 2);
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.status, 0);
});

test('--network: the image shared by 60 artworks failing twice is requested once per attempt and reported once per artwork', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [SHARED_IMAGE_PATH]: [UNAVAILABLE] });
  const dir = networkFixture(t, server.origin);
  const sharedUrl = repoRecord('artworks.json', 1).artwork_url;
  const sharingIds = JSON.parse(readRepo('artworks.json')).filter((a) => a.artwork_url === sharedUrl).map((a) => a.id);

  const run = await validateAsync(dir, ['--network']);

  assert.equal(sharingIds.length, 60);
  assert.deepEqual(
    run.errorLines.toSorted(),
    sharingIds
      .map((id) => `  ERROR [global] artworks.json id=${id} "artwork_url" answered 503, expected 200: ${server.urlOf(SHARED_IMAGE_PATH)}`)
      .toSorted(),
  );
  assert.equal(server.requestsFor(SHARED_IMAGE_PATH).length, 2);
  assert.equal(run.lastLine, `FAILED: 60 error(s), ${NETWORK_WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('--network: a value Check 10 rejected is reported by Check 10 only, with no reachability error for it', async (t) => {
  const server = await mediaServer(t, TODAY);
  const dir = networkFixture(t, server.origin, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: 'audio/2020/probe.mp3' }),
  });

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, [
    '  ERROR [global] audio-tracks.json id=2 "file" is not an absolute http(s) URL: audio/2020/probe.mp3',
  ]);
  assert.equal(server.requests.length, 58);
  assert.equal(run.status, 1);
});

// --- CI workflow and docs -------------------------------------------------------------------

const WORKFLOW = '.github/workflows/validate.yml';
const workflowLines = () => readRepoOrEmpty(WORKFLOW).split('\n').map((l) => l.trim());

// The job's steps, each as its trimmed non-empty lines (the first without its "- ").
function workflowSteps() {
  const body = readRepoOrEmpty(WORKFLOW).split(/^ *steps:\n/m)[1] ?? '';
  const marker = body.match(/^ *- /)?.[0] ?? '- ';
  return body
    .split(new RegExp(`^${marker}`, 'm'))
    .slice(1)
    .map((step) => step.split('\n').map((l) => l.trim()).filter((l) => l !== ''));
}

test('the workflow is named "Validate data" and triggers on pull_request and on push to main, never pull_request_target', () => {
  const workflow = readRepoOrEmpty(WORKFLOW);

  assert.match(workflow, /^name: Validate data$/m);
  assert.match(workflow, /^  pull_request:/m);
  assert.match(workflow, /^  push:\n    branches: \[main\]$/m);
  assert.equal(workflow.includes('pull_request_target'), false);
});

test('the workflow token is read-only at the top level and checkout does not persist credentials', () => {
  const workflow = readRepoOrEmpty(WORKFLOW);

  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.equal(workflowLines().includes('persist-credentials: false'), true);
  assert.equal(workflow.includes('secrets.'), false);
});

test('the workflow pins both actions to a full commit SHA with the version in a trailing comment', () => {
  const uses = workflowLines().filter((l) => l.replace(/^- /, '').startsWith('uses:'));

  assert.equal(uses.length, 2);
  assert.deepEqual(uses.filter((l) => !/uses: actions\/(checkout|setup-node)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(l)), []);
});

test('the workflow job "validate" runs on ubuntu-24.04 with Node 22, a 5-minute timeout and cancels superseded runs', () => {
  const workflow = readRepoOrEmpty(WORKFLOW);

  assert.match(workflow, /^  validate:$/m);
  assert.equal(workflowLines().includes('runs-on: ubuntu-24.04'), true);
  assert.equal(workflowLines().includes('timeout-minutes: 5'), true);
  assert.match(workflow, /node-version: ['"]?22['"]?$/m);
  assert.equal(workflowLines().includes('cancel-in-progress: true'), true);
});

test('the workflow runs the validator with --network, then the tests by explicit glob even when the validator failed', () => {
  const steps = workflowSteps();

  const validateStep = steps.findIndex((step) => step.includes('run: node scripts/validate.mjs --network'));
  const testStep = steps.findIndex((step) => step.includes('run: node --test "scripts/*.test.mjs"'));
  assert.notEqual(validateStep, -1);
  assert.equal(validateStep < testStep, true);
  assert.deepEqual(steps[testStep].filter((l) => l.startsWith('if:')), ['if: ${{ !cancelled() }}']);
  assert.deepEqual(steps[validateStep].filter((l) => l.startsWith('if:')), []);
});

test('README.md has a Validation section giving the offline and the --network command and saying both run in CI', () => {
  const readme = readRepo('README.md');
  const section = readme.slice(readme.search(/^#+ Validation\s*$/m)).split(/\n#+ /)[0];

  assert.match(readme, /^#+ Validation\s*$/m);
  assert.match(section, /node scripts\/validate\.mjs(?! --network)/);
  assert.equal(section.includes('node scripts/validate.mjs --network'), true);
  assert.match(section, /pull requests?/i);
  assert.match(section, /`main`|\bmain\b/);
});

// --- Green-pass additions (#8: spec Behaviors & Failure Paths, Edge Cases) ------------------

const MOVED_AUDIO_PATH = '/audio/moved/probe.mp3';
const FORBIDDEN = { status: 403, type: 'text/html' };

// A media host on 127.0.0.1 that holds every request open for `holdMs` and records the most
// requests it ever had open at once. Every path answers 200 with the type of its extension.
async function slowMediaServer(t, holdMs) {
  const load = { open: 0, peak: 0, total: 0 };
  const server = createServer((req, res) => {
    load.open += 1;
    load.total += 1;
    load.peak = Math.max(load.peak, load.open);
    setTimeout(() => {
      load.open -= 1;
      res.writeHead(200, { 'Content-Type': req.url.includes('.png') ? 'image/png' : 'audio/mpeg' });
      res.end();
    }, holdMs);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, load };
}

// A media host on 127.0.0.1 where `fromPath` answers 302 to `toPath`; every other path
// answers 200 with the type of its extension, except track 12 (404, as on the real host).
async function redirectingMediaServer(t, fromPath, toPath) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push({ method: req.method, path: req.url });
    if (req.url === fromPath) {
      res.writeHead(302, { Location: toPath });
    } else if (req.url === TRACK_12_PATH) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
    } else {
      res.writeHead(200, { 'Content-Type': req.url.includes('.png') ? 'image/png' : 'audio/mpeg' });
    }
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, requests };
}

test('a stops-to-stations.json whose top level is an object is rejected as not an array, exit 1 and no checks', (t) => {
  const dir = fixture(t, { files: { 'stops-to-stations.json': '{"stopId": "1"}' } });

  const run = validate(dir);

  assertLoadFailure(
    run,
    /^  ERROR \[global\] stops-to-stations\.json could not be loaded: TypeError: top level is not an array$/m,
  );
});

test('a subway stop whose "subway_lines" is a string, not an array, is one missing-required-field ERROR, and exits 1', (t) => {
  const dir = fixture(t, {
    files: { 'subway-stops.json': withPatchedRecord('subway-stops.json', 135, { subway_lines: 'Air Train' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, ['  ERROR [global] subway-stops.json id=135 is missing required field "subway_lines"']);
  assert.equal(run.status, 1);
});

test('track 9 leaving the deferred 6+9 group as track 2 joins it is an ERROR for the 2,6 group plus a stale ERROR for the 6+9 deferral', (t) => {
  const sharedUrl = repoRecord('audio-tracks.json', 6).file;
  const tracks = JSON.parse(onNewHost(readRepo('audio-tracks.json')));
  byId(tracks, 9).file = UNUSED_AUDIO_URL;
  byId(tracks, 2).file = sharedUrl;
  const dir = fixture(t, { audioTracks: JSON.stringify(tracks, null, 2) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json ids=2,6 share one "file": ${sharedUrl}`,
    `  ERROR deferral duplicate-file audio-tracks.json id=6,9 (#4) ${STALE_SUFFIX}`,
  ]);
  assert.equal(run.lastLine, `FAILED: 2 error(s), ${WARNINGS - 1} warning(s).`);
  assert.equal(run.status, 1);
});

test('an unknown argument beside --network exits 2 with the usage line and sends no request', async (t) => {
  const server = await mediaServer(t, TODAY);
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network', '--bogus']);

  assert.equal(run.stderr.includes('Unknown argument: --bogus'), true);
  assert.equal(run.stderr.includes('Usage: node scripts/validate.mjs [--network]'), true);
  assert.deepEqual(server.requests, []);
  assert.equal(run.status, 2);
});

test('--network: a 403 on a track with no deferral is an answer: one ERROR naming the status, exactly one request, and exits 1', async (t) => {
  const server = await mediaServer(t, { ...TODAY, [TRACK_2_PATH]: [FORBIDDEN] });
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" answered 403, expected 200: ${server.urlOf(TRACK_2_PATH)}`,
  ]);
  assert.equal(server.requestsFor(TRACK_2_PATH).length, 1);
  assert.equal(run.status, 1);
});

test('--network: a 302 to a URL answering 200 audio/mpeg is followed with a HEAD and passes: no error, exit 0', async (t) => {
  const server = await redirectingMediaServer(t, TRACK_2_PATH, MOVED_AUDIO_PATH);
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(server.requests.filter((r) => r.path === MOVED_AUDIO_PATH), [{ method: 'HEAD', path: MOVED_AUDIO_PATH }]);
  assert.deepEqual(run.errorLines, []);
  assert.equal(run.lastLine, OK_NETWORK_LINE);
  assert.equal(run.status, 0);
});

test('--network: never has more than 6 requests open at once while checking all 59 URLs', async (t) => {
  const server = await slowMediaServer(t, 100);
  const dir = networkFixture(t, server.origin);

  const run = await validateAsync(dir, ['--network']);

  assert.equal(server.load.total, 59);
  assert.equal(server.load.peak, 6);
  assert.equal(run.status, 0);
});

// --- Green-pass additions (#8 review: output shape, testing-rules rule 11) -------------------
// Consumer: the GitHub Actions runner reads the validator's stdout line by line and treats a
// line starting "::" as a workflow command; "OK:" is the validator's own success line.

const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const BREAKS = `\n::error::forged annotation\r\nOK: 0 errors.${LS}::warning::forged`;
const FLAT = ' ::error::forged annotation OK: 0 errors. ::warning::forged';
const ANY_LINE_BREAK = new RegExp(`\\r\\n|[\\n\\r\\v\\f\\x85${LS}${PS}]`);

// Stdout lines, split on every line-break character, that a log reader would take for a
// workflow command or for the validator's success line.
const forgedLines = (run) =>
  run.lines
    .join('\n')
    .split(ANY_LINE_BREAK)
    .filter((l) => /^\s*(::|OK:)/.test(l));

test('a non-URL track "file" holding line breaks, "::error::" and "OK:" is one ERROR line: stdout matches the break-free run line for line', (t) => {
  const control = validate(
    fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: `not a url${FLAT}` }) }),
  );
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: `not a url${BREAKS}` }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" is not an absolute http(s) URL: not a url${FLAT}`,
  ]);
  assert.deepEqual(forgedLines(run), []);
  assert.deepEqual(run.lines, control.lines);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('an r2.dev "title" holding line breaks, "::error::" and "OK:" is one Check 7 ERROR line and no stdout line starts "::" or "OK:"', (t) => {
  const control = validate(
    fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { title: `see r2.dev${FLAT}` }) }),
  );
  const dir = fixture(t, { audioTracks: withPatchedRecord('audio-tracks.json', 2, { title: `see r2.dev${BREAKS}` }) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "title" uses the r2.dev host: see r2.dev${FLAT}`,
  ]);
  assert.deepEqual(forgedLines(run), []);
  assert.deepEqual(run.lines, control.lines);
  assert.equal(run.status, 1);
});

test('an "artwork_url" that parses as a URL but holds line breaks is one media-kind ERROR line and no stdout line starts "::" or "OK:"', (t) => {
  const control = validate(
    fixture(t, { artworks: withPatchedRecord('artworks.json', 1, { artwork_url: `https://${NEW_HOST}/images/probe.txt${FLAT}` }) }),
  );
  const dir = fixture(t, {
    artworks: withPatchedRecord('artworks.json', 1, { artwork_url: `https://${NEW_HOST}/images/probe.txt${BREAKS}` }),
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] artworks.json id=1 "artwork_url" is not an image file (.png, .jpg, .jpeg, .webp): https://${NEW_HOST}/images/probe.txt${FLAT}`,
  ]);
  assert.deepEqual(forgedLines(run), []);
  assert.deepEqual(run.lines, control.lines);
  assert.equal(run.status, 1);
});

test('two tracks sharing a "file" that holds line breaks are one duplicate-file ERROR line and no stdout line starts "::" or "OK:"', (t) => {
  const sharedWith = (tail) => {
    const tracks = JSON.parse(onNewHost(readRepo('audio-tracks.json')));
    byId(tracks, 2).file = `https://${NEW_HOST}/audio/2020/probe${tail}.mp3`;
    byId(tracks, 3).file = `https://${NEW_HOST}/audio/2020/probe${tail}.mp3`;
    return JSON.stringify(tracks, null, 2);
  };
  const control = validate(fixture(t, { audioTracks: sharedWith(FLAT) }));
  const dir = fixture(t, { audioTracks: sharedWith(BREAKS) });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json ids=2,3 share one "file": https://${NEW_HOST}/audio/2020/probe${FLAT}.mp3`,
  ]);
  assert.deepEqual(forgedLines(run), []);
  assert.deepEqual(run.lines, control.lines);
  assert.equal(run.status, 1);
});

test('a string id holding line breaks is echoed on one line by both the id ERROR and the missing-field ERROR, and no stdout line starts "::" or "OK:"', (t) => {
  const dir = fixture(t, {
    files: { 'artists.json': withExtraRecord('artists.json', { id: `x${BREAKS}`, name: 'Probe', biography: '' }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] artists.json record #${JSON.parse(readRepo('artists.json')).length} has an id that is not a finite number: "x\\n::error::forged annotation\\r\\nOK: 0 errors. ::warning::forged"`,
    `  ERROR [global] artists.json id=x${FLAT} is missing required field "biography"`,
  ]);
  assert.deepEqual(forgedLines(run), []);
  assert.equal(run.lastLine, `FAILED: 2 error(s), ${WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});

test('a stop "name" holding line breaks is echoed on one line by the unknown-artwork ERROR and by its line warning, and no stdout line starts "::" or "OK:"', (t) => {
  const control = validate(
    fixture(t, {
      files: { 'subway-stops.json': withPatchedRecord('subway-stops.json', 135, { name: `Terminal 8${FLAT}`, artwork_ids: [99999] }) },
    }),
  );
  const dir = fixture(t, {
    files: { 'subway-stops.json': withPatchedRecord('subway-stops.json', 135, { name: `Terminal 8${BREAKS}`, artwork_ids: [99999] }) },
  });

  const run = validate(dir);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] stop id=135 "Terminal 8${FLAT}" references artwork id=99999 not found in artworks.json`,
  ]);
  assert.equal(run.warnLines.filter((l) => l.includes(`Terminal 8${FLAT}`)).length, 1);
  assert.deepEqual(forgedLines(run), []);
  assert.deepEqual(run.lines, control.lines);
  assert.equal(run.status, 1);
});

test('--network: a 404 on a "file" URL holding line breaks is one media-status ERROR line and no stdout line starts "::" or "OK:"', async (t) => {
  const brokenPath = `/audio/2020/probe${BREAKS}.mp3`;
  const requestPath = new URL(`https://${NEW_HOST}${brokenPath}`).pathname;
  const server = await mediaServer(t, { ...TODAY, [requestPath]: [NOT_FOUND] });
  const dir = networkFixture(t, server.origin, {
    audioTracks: withPatchedRecord('audio-tracks.json', 2, { file: `https://${NEW_HOST}${brokenPath}` }),
  });

  const run = await validateAsync(dir, ['--network']);

  assert.deepEqual(run.errorLines, [
    `  ERROR [global] audio-tracks.json id=2 "file" answered 404, expected 200: ${server.origin}/audio/2020/probe${FLAT}.mp3`,
  ]);
  assert.equal(server.requestsFor(requestPath).length, 1);
  assert.deepEqual(forgedLines(run), []);
  assert.equal(run.lastLine, `FAILED: 1 error(s), ${NETWORK_WARNINGS} warning(s).`);
  assert.equal(run.status, 1);
});
