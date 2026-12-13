const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { window: {} };
vm.runInNewContext(
  fs.readFileSync('prototype/js/data.js', 'utf8'),
  context,
  { filename: 'prototype/js/data.js' }
);

const spaces = context.window.ECHONOTE_DATA.COURSE_SPACES;

assert.deepEqual(
  Array.from(spaces, (space) => space.id),
  ['os', 'java', 'probability', 'english']
);
assert.equal(spaces.find((space) => space.id === 'os').status, 'active');
assert.equal(spaces.find((space) => space.id === 'java').status, 'preview');

console.log('course-space.test.js passed');
