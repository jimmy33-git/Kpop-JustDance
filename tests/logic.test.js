'use strict';
const assert = require('assert');
const { parseYouTubeId, fmtTime, nextRate, isNewSong, loopRange, makePairCode, difficultyDots } = require('../app.js');

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }

check('parse watch url', () => assert.strictEqual(parseYouTubeId('https://www.youtube.com/watch?v=9qYbGdaQ47A&t=3s'), '9qYbGdaQ47A'));
check('parse youtu.be', () => assert.strictEqual(parseYouTubeId('https://youtu.be/D968qfUZMUE?si=abc'), 'D968qfUZMUE'));
check('parse shorts', () => assert.strictEqual(parseYouTubeId('https://www.youtube.com/shorts/k_fEyObBnAo'), 'k_fEyObBnAo'));
check('parse live', () => assert.strictEqual(parseYouTubeId('https://www.youtube.com/live/9qYbGdaQ47A'), '9qYbGdaQ47A'));
check('parse embed', () => assert.strictEqual(parseYouTubeId('https://www.youtube.com/embed/D968qfUZMUE'), 'D968qfUZMUE'));
check('parse music', () => assert.strictEqual(parseYouTubeId('https://music.youtube.com/watch?v=43q6YrF4IOg&list=x'), '43q6YrF4IOg'));
check('parse pure id', () => assert.strictEqual(parseYouTubeId('k_fEyObBnAo'), 'k_fEyObBnAo'));
check('parse invalid', () => assert.strictEqual(parseYouTubeId('https://example.com/foo'), null));
check('parse empty', () => assert.strictEqual(parseYouTubeId(''), null));

check('fmtTime', () => {
  assert.strictEqual(fmtTime(0), '00:00');
  assert.strictEqual(fmtTime(65), '01:05');
  assert.strictEqual(fmtTime(null), '--:--');
});

check('nextRate cycles', () => {
  assert.strictEqual(nextRate(0.5), 0.75);
  assert.strictEqual(nextRate(0.75), 1.0);
  assert.strictEqual(nextRate(1.0), 0.5);
});

check('isNewSong within 7 days', () => {
  const now = new Date('2026-12-11T12:00:00').getTime();
  assert.strictEqual(isNewSong({ addedDate: '2026-12-10' }, now), true);
  assert.strictEqual(isNewSong({ addedDate: '2026-11-01' }, now), false);
  assert.strictEqual(isNewSong({}, now), false);
});

check('loopRange chorus', () => {
  assert.deepStrictEqual(loopRange({ chorusStart: 3, chorusEnd: 40 }, null, 60), [3, 40]);
});

check('loopRange AB wins', () => {
  assert.deepStrictEqual(loopRange({ chorusStart: 3, chorusEnd: 40 }, { on: true, a: 10, b: 20 }, 60), [10, 20]);
});

check('loopRange AB invalid falls back', () => {
  assert.deepStrictEqual(loopRange({ chorusStart: 3, chorusEnd: 40 }, { on: true, a: 20, b: 10 }, 60), [3, 40]);
});

check('loopRange open end uses duration', () => {
  assert.deepStrictEqual(loopRange({ chorusStart: 0, chorusEnd: 0 }, null, 95), [0, 95]);
});

check('makePairCode length and charset', () => {
  const code = makePairCode(() => 0.5);
  assert.strictEqual(code.length, 8);
  assert.ok(/^[A-Z2-9]{8}$/.test(code));
});

check('difficultyDots', () => {
  assert.strictEqual(difficultyDots(1), '●○○');
  assert.strictEqual(difficultyDots(3), '●●●');
});

console.log(`\nAll ${passed} tests passed.`);
