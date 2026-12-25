/**
 * Portable question papers: export a paper (with its datasets and images) to
 * one JSON file, and import such a file into a new exam. Papers exported by
 * the previous app version are read too.
 */
import { legacyQuestion } from './archive.js';
import { fromServer, toPayload } from './questions.js';
import { DEFAULT_SETTINGS } from './settings.js';

export const PAPER_FORMAT = 'codeleaf-paper';

/**
 * Build the export file.
 * @param {{title: string, settings: object, questions: object[]}} exam   mentor view
 * @param {{datasetId: string, name: string, documents: object[]}[]} datasets  with documents (from the archive)
 * @param {{id: string, name: string, mimeType: string, dataUri: string}[]} media
 */
export function buildPaperFile(exam, datasets, media) {
  return {
    format: PAPER_FORMAT, version: 2, title: exam.title, settings: { ...exam.settings },
    questions: exam.questions.map((q) => ({ ...toPayload(q), media: (q.media ?? []).map(({ id, name, mimeType }) => ({ id, name, mimeType })) })),
    datasets: datasets.map(({ datasetId, name, documents }) => ({ datasetId, name, documents })),
    media,
  };
}

const flag = (value) => value === true || value === '1' || value === 1;

/** Read a paper file into {title, settings, questions, datasets, media}. Throws on bad input. */
export function readPaperFile(text) {
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.questions)) throw new Error('This file has no questions.');
  if (data.format === PAPER_FORMAT) {
    return {
      title: data.title ?? '', settings: { ...DEFAULT_SETTINGS, ...data.settings },
      questions: data.questions.map((q) => fromServer({ ...q, media: q.media ?? (q.mediaIds ?? []).map((id) => ({ id })) })),
      datasets: (data.datasets ?? []).map((d) => ({ datasetId: d.datasetId, name: d.name, documents: d.documents ?? [] })),
      media: data.media ?? [],
    };
  }
  const media = data.questions.flatMap((q) => (q.mediaData ?? []).map((m) => ({ id: m.id, name: m.filename ?? 'image', mimeType: m.contentType ?? '', dataUri: m.dataUri })));
  return {
    title: data.title ?? '',
    settings: {
      ...DEFAULT_SETTINGS, timed: flag(data.timed), durationMinutes: parseInt(data.duration, 10) || 60,
      fullscreenRequired: flag(data.fullscreenMode), blockCopyPaste: flag(data.blockCopyPaste),
      maxFullscreenExits: parseInt(data.maxFullscreenExits, 10) || 5, maxCopyPasteAttempts: parseInt(data.maxCopyPasteAttempts, 10) || 3,
    },
    questions: data.questions.map(legacyQuestion),
    datasets: (data.datasets ?? []).map((d) => ({ datasetId: d.datasetId, name: d.name, documents: d.docs ?? d.documents ?? [] })),
    media,
  };
}

/**
 * Point imported questions at the new exam's datasets and images.
 * @param {object[]} questions
 * @param {Map<string, string>} datasetIds  old → new
 * @param {Map<string, object>} mediaRefs   old id → new media ref
 */
export function remapPaper(questions, datasetIds, mediaRefs) {
  return questions.map((q) => {
    const copy = structuredClone(q);
    for (const [oldId, ref] of mediaRefs) copy.text = String(copy.text ?? '').split(`[media:${oldId}]`).join(`[media:${ref.id}]`);
    copy.media = (copy.media ?? []).map((m) => mediaRefs.get(m.id) ?? null).filter(Boolean);
    if (copy.query) {
      copy.query.datasetIds = copy.query.datasetIds.map((id) => datasetIds.get(id)).filter(Boolean);
      copy.query.answerKey = null;
    }
    return copy;
  });
}

/** Blob from a data: URI (no network). */
export function dataUriToBlob(dataUri) {
  const [head, body = ''] = String(dataUri).split(',', 2);
  const mime = head.match(/^data:([^;]+)/)?.[1] ?? 'application/octet-stream';
  const bytes = head.includes(';base64') ? Uint8Array.from(atob(body), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(body));
  return new Blob([bytes], { type: mime });
}
