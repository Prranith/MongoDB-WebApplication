/**
 * Question kinds (Strategy registry). Every rule that depends on the question
 * type (its part of the paper, the wire shape, readiness checks, preparation
 * steps, the student's answer) lives in one entry per kind, so a new type is
 * added here and in the view strategies keyed by `kind.id`
 * (views/mentor/editors/index.js, views/student/runners.js and the PARTS /
 * ANSWERS maps in views/shared/paper-view.js and submission-viewer.js), not by
 * editing if/else chains across the feature.
 *
 * Types map to kinds: mcq → mcq, coding → coding, mongo_query and sql_query →
 * query. The server sends only these types; anything else is handled as a
 * query, as it always was.
 */

export const CODING_LANGUAGES = Object.freeze(['python', 'cpp', 'c', 'java', 'javascript']);
export const LANGUAGE_LABELS = Object.freeze({ python: 'Python 3', cpp: 'C++', c: 'C', java: 'Java', javascript: 'JavaScript' });

export const STARTER_CODE = Object.freeze({
  python: 'import sys\n\nfor line in sys.stdin:\n    print(int(line) * 2)\n',
  cpp: '#include <iostream>\nusing namespace std;\n\nint main() {\n    int n;\n    while (cin >> n) {\n        cout << n * 2 << endl;\n    }\n    return 0;\n}\n',
  c: '#include <stdio.h>\n\nint main() {\n    int n;\n    while (scanf("%d", &n) != EOF) {\n        printf("%d\\n", n * 2);\n    }\n    return 0;\n}\n',
  java: 'import java.util.Scanner;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        while (sc.hasNextInt()) {\n            System.out.println(sc.nextInt() * 2);\n        }\n    }\n}\n',
  javascript: 'const value = Number(readline());\nconsole.log(value * 2);\n',
});

export const QUERY_PLACEHOLDER = Object.freeze({
  sql_query: 'SELECT * FROM users LIMIT 10;',
  mongo_query: 'db.collection.find({})',
});

/**
 * @typedef {object} QuestionKind
 * @property {'mcq'|'coding'|'query'} id     also the key of the view strategies
 * @property {string} part                   the question's field holding the type-specific part
 * @property {(type: string) => object} create          the part of a new, valid-by-default question
 * @property {(part?: object) => object} normalize      the part of a question from the server, every field filled in
 * @property {(part: object) => object} payload         the part's wire shape (PUT /questions)
 * @property {(part: object) => string[]} problems      what blocks grading (sentences without the "Q1:" prefix)
 * @property {(q: object) => object[]} preparation      automatic steps before the exam starts
 * @property {AnswerRules} answer
 */

/**
 * The student's answer to a question of this kind. `entry` is the AnswerBook's
 * raw record ({selectedOptions, language, code, query}); `book` its readers.
 * @typedef {object} AnswerRules
 * @property {(entry: object, saved: object) => void} restore    adopt a saved submission's `answer`
 * @property {(book: import('./answers.js').AnswerBook, q: object) => boolean} hasValue
 * @property {(book: import('./answers.js').AnswerBook, q: object) => object} payload   the submission's `answer`
 */

const blank = (value) => !String(value ?? '').trim();
const emptyTemplate = (language) => ({ starterCode: STARTER_CODE[language] ?? '', driverCode: '', editorialCode: '' });

/** The language whose editorial solution generates the expected outputs, or null. */
export function editorialLanguage(coding) {
  return coding.allowedLanguages.find((lang) => (coding.templates[lang]?.editorialCode ?? '').trim()) ?? null;
}

/** @type {QuestionKind} */
const MCQ = Object.freeze({
  id: 'mcq',
  part: 'mcq',
  create: () => ({ options: ['', '', '', ''], correctOptions: [0], multiSelect: false, partialCredit: false }),
  normalize: (part) => ({ options: [], correctOptions: [], multiSelect: false, partialCredit: false, ...part }),
  payload: ({ options, correctOptions, multiSelect, partialCredit }) => ({
    options: [...options], correctOptions: [...correctOptions], multiSelect: !!multiSelect, partialCredit: !!(multiSelect && partialCredit),
  }),
  problems: (part) => (part.options.some(blank) ? ['an option is empty'] : []),
  preparation: () => [],
  answer: {
    restore: (entry, saved) => { entry.selectedOptions = [...(saved.selectedOptions ?? [])]; },
    hasValue: (book, q) => book.selectedOptions(q).length > 0,
    payload: (book, q) => ({ selectedOptions: book.selectedOptions(q) }),
  },
});

/** @type {QuestionKind} */
const CODING = Object.freeze({
  id: 'coding',
  part: 'coding',
  create: () => ({
    allowedLanguages: [...CODING_LANGUAGES], templateType: 'scratch',
    templates: Object.fromEntries(CODING_LANGUAGES.map((lang) => [lang, emptyTemplate(lang)])),
    testCases: [{ input: '', expectedOutput: '', isSample: true }],
  }),
  normalize: (part) => {
    const coding = { allowedLanguages: [], templateType: 'scratch', templates: {}, testCases: [], ...part };
    for (const lang of CODING_LANGUAGES) coding.templates[lang] = { ...emptyTemplate(lang), starterCode: '', ...coding.templates[lang] };
    return coding;
  },
  payload: ({ allowedLanguages, templateType, templates, testCases }) => ({
    allowedLanguages: [...allowedLanguages], templateType,
    templates: Object.fromEntries(allowedLanguages.map((lang) => [lang, { ...emptyTemplate(lang), starterCode: '', ...templates[lang] }])),
    testCases: testCases.map(({ input, expectedOutput, isSample }) => ({ input, expectedOutput, isSample: !!isSample })),
  }),
  problems: (part) => {
    if (!part.testCases.length) return ['no test cases, so it cannot be graded'];
    if (part.testCases.some((c) => blank(c.expectedOutput))) {
      return [`some test cases have no expected output${editorialLanguage(part) ? '' : ' and there is no editorial solution to generate it'}`];
    }
    return [];
  },
  /** Outputs are generated only where some test case has no expected output yet. */
  preparation: (q) => {
    if (!q.coding.testCases.some((c) => blank(c.expectedOutput))) return [];
    const language = editorialLanguage(q.coding);
    return language ? [{ kind: 'outputs', questionId: q.id, language }] : [];
  },
  answer: {
    restore: (entry, saved) => {
      if (!saved.language) return;
      entry.language = saved.language;
      entry.code[saved.language] = saved.code ?? '';
    },
    hasValue: (book, q) => Boolean(book.code(q).trim()),
    payload: (book, q) => {
      const language = book.language(q);
      return { code: book.code(q, language), language };
    },
  },
});

/** @type {QuestionKind} */
const QUERY = Object.freeze({
  id: 'query',
  part: 'query',
  create: (type) => ({ datasetIds: [], expectedQuery: QUERY_PLACEHOLDER[type] ?? '', orderSensitive: false, answerKey: null }),
  normalize: (part) => ({ datasetIds: [], expectedQuery: '', orderSensitive: false, answerKey: null, ...part }),
  payload: ({ datasetIds, expectedQuery, orderSensitive }) => ({ datasetIds: [...datasetIds], expectedQuery, orderSensitive: !!orderSensitive }),
  problems: (part) => {
    if (!part.datasetIds.length) return ['no dataset selected'];
    if (!part.expectedQuery.trim()) return ['no expected query'];
    if (!part.answerKey?.frozen) return ['the expected answer is not frozen; students would score 0'];
    return [];
  },
  preparation: (q) => (!q.query.answerKey?.frozen && q.query.datasetIds.length && q.query.expectedQuery.trim()
    ? [{ kind: 'freeze', questionId: q.id }] : []),
  answer: {
    restore: (entry, saved) => { entry.query = saved.query ?? ''; },
    hasValue: (book, q) => Boolean(book.query(q).trim()),
    payload: (book, q) => ({ query: book.query(q) }),
  },
});

const KINDS = Object.freeze({ mcq: MCQ, coding: CODING, mongo_query: QUERY, sql_query: QUERY });

/** @returns {QuestionKind} */
export const questionKind = (type) => KINDS[type] ?? QUERY;
