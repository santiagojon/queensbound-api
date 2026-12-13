// Acceptance tests for #7: media served from the custom domain, r2.dev rejected.
// Run from the repo root: node --test scripts/validate.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const OLD_HOST = 'pub-b2e02568966e460ebfd99515d9298e80.r2.dev';
const NEW_HOST = 'queensbound-media.jw-santiago.com';
const OLD_AUDIO_URL = `https://${OLD_HOST}/audio/2020/probe.mp3`;
const OLD_IMAGE_URL = `https://${OLD_HOST}/images/probe.png`;
const OK_LINE = 'OK: 0 errors, 13 warning(s) on allowlisted lines.';

const readRepo = (name) => readFileSync(join(root, name), 'utf8');
const onNewHost = (text) => text.split(OLD_HOST).join(NEW_HOST);
const onOldHost = (text) => text.split(NEW_HOST).join(OLD_HOST);
const byId = (records, id) => records.find((r) => r.id === id);

// Builds a throwaway copy of the repo layout the validator reads, with both media files
// on the new host unless a test overrides their text. `null` omits the file.
function fixture(t, { audioTracks, artworks } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'qb-validate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'scripts'));
  copyFileSync(join(root, 'scripts', 'validate.mjs'), join(dir, 'scripts', 'validate.mjs'));
  copyFileSync(join(root, 'subway-stops.json'), join(dir, 'subway-stops.json'));
  copyFileSync(join(root, 'stops-to-stations.json'), join(dir, 'stops-to-stations.json'));
  const files = {
    'audio-tracks.json': audioTracks === undefined ? onNewHost(readRepo('audio-tracks.json')) : audioTracks,
    'artworks.json': artworks === undefined ? onNewHost(readRepo('artworks.json')) : artworks,
  };
  for (const [name, text] of Object.entries(files)) {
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

function validate(dir) {
  const res = spawnSync(process.execPath, [join(dir, 'scripts', 'validate.mjs')], { encoding: 'utf8' });
  const lines = res.stdout.split('\n');
  return {
    status: res.status,
    stderr: res.stderr,
    lines,
    errorLines: lines.filter((l) => l.startsWith('  ERROR ')),
    lastLine: lines.filter((l) => l !== '').at(-1),
  };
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
  assert.equal(run.lastLine, 'FAILED: 1 error(s), 13 warning(s).');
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
  assert.equal(run.lastLine, 'FAILED: 1 error(s), 13 warning(s).');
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
  assert.equal(run.lastLine, 'FAILED: 2 error(s), 13 warning(s).');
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
  assert.equal(run.lastLine, 'FAILED: 122 error(s), 13 warning(s).');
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
  assert.equal(run.lastLine, 'FAILED: 1 error(s), 13 warning(s).');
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
  assert.equal(run.lastLine, 'FAILED: 1 error(s), 13 warning(s).');
  assert.equal(run.status, 1);
});
