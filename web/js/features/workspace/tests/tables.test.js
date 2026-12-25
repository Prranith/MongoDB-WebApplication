import assert from 'node:assert/strict';
import { test } from 'node:test';

import { starterContent } from '../domain/languages.js';
import { storageLabel } from '../views/page-input.js';

test('starter content for every known extension (one table entry each)', () => {
  const cpp = '#include <iostream>\nusing namespace std;\n\nint main() {\n    cout << "Hello World" << endl;\n    return 0;\n}\n';
  assert.equal(starterContent('a.py'), '# Python 3 script\nprint("Hello World")\n');
  for (const ext of ['cpp', 'cc', 'cxx']) assert.equal(starterContent(`a.${ext}`), cpp);
  assert.equal(starterContent('a.c'), '#include <stdio.h>\n\nint main() {\n    printf("Hello World\\n");\n    return 0;\n}\n');
  assert.equal(starterContent('src/9lives.java'),
    'public class Main9lives {\n    public static void main(String[] args) {\n        System.out.println("Hello from Main9lives!");\n    }\n}\n');
  assert.equal(starterContent('a.js'), '// JavaScript\nconst value = 10;\nconsole.log(value);\n');
  assert.equal(starterContent('q.mongodb'), '// MongoDB query\ndb.users.find({});\n');
  assert.equal(starterContent('q.mongo'), '// MongoDB query\ndb.users.find({});\n');
  assert.equal(starterContent('q.sql'), '-- SQL query\nSELECT * FROM users LIMIT 10;\n');
  assert.equal(starterContent('data.json'), '{\n}\n');
  assert.equal(starterContent('docs/Notes.md'), '# Notes\n');
  assert.equal(starterContent('x.toString'), '');
  assert.equal(starterContent('x.constructor'), '', 'object prototype keys are not starters');
});

test('storage labels name the folder, the copy or the account', () => {
  assert.equal(storageLabel('local', 'proj', null), 'Local folder · proj');
  assert.equal(storageLabel('snapshot', 'proj', null), 'Read-only copy · proj');
  assert.equal(storageLabel('browser', '', { name: 'Ana' }), 'Browser workspace · Ana');
  assert.equal(storageLabel('browser', '', { email: 'a@b.c' }), 'Browser workspace · a@b.c');
  assert.equal(storageLabel('browser', '', {}), 'Browser workspace · signed in');
  assert.equal(storageLabel(undefined, '', null), 'Browser workspace · guest');
});
