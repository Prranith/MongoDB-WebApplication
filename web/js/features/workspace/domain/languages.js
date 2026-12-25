/**
 * What the workspace knows about file types (pure): editor language, icon
 * and starter content. Whether a file can *run* is decided by the runner
 * registry, not here.
 */
import { basename, extension, stem } from './paths.js';

/** Extension -> key of LANGUAGES in ui/code-editor.js (editor highlighting only). */
const EDITOR_LANGUAGE = {
  py: 'python', pyw: 'python', pyi: 'python',
  c: 'c', h: 'cpp',
  cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
  java: 'java',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'javascript', tsx: 'javascript',
  sql: 'sql',
  mongodb: 'mongodb', mongo: 'mongodb',
  json: 'json', jsonc: 'json', json5: 'json',
};

const LABELS = {
  python: 'Python 3', c: 'C', cpp: 'C++', java: 'Java', javascript: 'JavaScript', sql: 'SQL',
  mongodb: 'MongoDB Query', json: 'JSON', plain: 'Plain Text',
};

/** Material icon theme names (web/assets/icons/material/<name>.svg). */
const ICON_BY_EXTENSION = {
  mongo: 'database', mongodb: 'database', sql: 'database', sqlite: 'database', db: 'database',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', c: 'c', h: 'h', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'hpp',
  java: 'java', py: 'python', pyw: 'python', pyi: 'python', cs: 'csharp', go: 'go', rs: 'rust',
  swift: 'swift', kt: 'kotlin', php: 'php', rb: 'ruby', dart: 'dart', scala: 'scala', lua: 'lua',
  r: 'r', ex: 'elixir', exs: 'elixir', zig: 'zig', html: 'html', htm: 'html', css: 'css', scss: 'css',
  less: 'css', json: 'json', jsonc: 'json', xml: 'xml', yaml: 'yaml', yml: 'yaml', md: 'markdown',
  markdown: 'markdown', sh: 'console', bash: 'console', bat: 'console', ps1: 'powershell',
  graphql: 'graphql', gql: 'graphql', vue: 'vue', svelte: 'svelte', toml: 'toml', ini: 'settings',
  asm: 'assembly', m: 'objective-c', mm: 'objective-cpp',
};
const ICON_BY_NAME = { dockerfile: 'docker', 'readme.md': 'markdown', 'package.json': 'json' };
const ICON_ROOT = '/assets/icons/material';

/** Editor language for a path; "plain" when unknown. */
export const languageForPath = (path) => EDITOR_LANGUAGE[extension(path)] ?? 'plain';

/** Human label for an editor language key. */
export const languageLabel = (language) => LABELS[language] ?? LABELS.plain;

/** URL of the icon for a file, or of the (open) folder icon. */
export function iconForPath(path, { folder = false, open = false } = {}) {
  if (folder) return `${ICON_ROOT}/${open ? 'folder-base-open' : 'folder-base'}.svg`;
  const name = basename(path).toLowerCase();
  return `${ICON_ROOT}/${ICON_BY_NAME[name] ?? ICON_BY_EXTENSION[extension(path)] ?? 'document'}.svg`;
}

/** A Java class name derived from a file name ("my-app.java" -> "my_app"). */
export function javaClassName(path) {
  const cleaned = stem(path).replace(/[^A-Za-z0-9_$]/g, '_');
  return /^[A-Za-z_$]/.test(cleaned) ? cleaned : `Main${cleaned}`;
}

/** Starter content for a brand-new file, chosen by its extension. */
export function starterContent(path) {
  const ext = extension(path);
  return Object.hasOwn(STARTERS, ext) ? STARTERS[ext](path) : '';
}

const CPP_STARTER = '#include <iostream>\nusing namespace std;\n\nint main() {\n    cout << "Hello World" << endl;\n    return 0;\n}\n';
const MONGO_STARTER = '// MongoDB query\ndb.users.find({});\n';

/** Extension -> starter content for a new file (a new language is one entry). */
const STARTERS = Object.freeze({
  py: () => '# Python 3 script\nprint("Hello World")\n',
  cpp: () => CPP_STARTER,
  cc: () => CPP_STARTER,
  cxx: () => CPP_STARTER,
  c: () => '#include <stdio.h>\n\nint main() {\n    printf("Hello World\\n");\n    return 0;\n}\n',
  java: (path) => {
    const name = javaClassName(path);
    return `public class ${name} {\n    public static void main(String[] args) {\n        System.out.println("Hello from ${name}!");\n    }\n}\n`;
  },
  js: () => '// JavaScript\nconst value = 10;\nconsole.log(value);\n',
  mongodb: () => MONGO_STARTER,
  mongo: () => MONGO_STARTER,
  sql: () => '-- SQL query\nSELECT * FROM users LIMIT 10;\n',
  json: () => '{\n}\n',
  md: (path) => `# ${stem(path)}\n`,
});
