/**
 * Export a paper to one JSON file (with dataset documents and images) and
 * import such a file into an exam: datasets and images are uploaded again
 * and the questions are re-pointed at the new ids before saving.
 */
import { buildPaperFile, dataUriToBlob, remapPaper } from '../model/paper-transfer.js';
import { paperPayload } from '../model/questions.js';
import { blobToDataUri, downloadJson, fileSlug } from './files.js';

/**
 * Download the exam's paper file.
 * @param {import('../app.js').ExamApp} app
 * @param {object} exam  mentor view (questions, datasets)
 */
export async function exportPaper(app, exam) {
  const archive = exam.datasets?.length ? await app.exams.archive(exam.roomId) : { datasets: [] };
  const media = [];
  const seen = new Set();
  for (const question of exam.questions ?? []) {
    for (const ref of question.media ?? []) {
      if (!ref?.id || seen.has(ref.id)) continue;
      seen.add(ref.id);
      try {
        const blob = await app.media.download(ref.id);
        media.push({ id: ref.id, name: ref.name ?? 'image', mimeType: ref.mimeType ?? blob.type, dataUri: await blobToDataUri(blob) });
      } catch {
        // An image that cannot be fetched is left out; its [media:id] marker stays in the text.
      }
    }
  }
  downloadJson(buildPaperFile(exam, archive.datasets ?? [], media), `${fileSlug(exam.title)}_paper.json`);
  return { questions: exam.questions?.length ?? 0, images: media.length, datasets: archive.datasets?.length ?? 0 };
}

const uniqueName = (name, taken) => {
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${name} (${n})`;
  taken.add(candidate.toLowerCase());
  return candidate;
};

/**
 * Import a paper read with readPaperFile into an exam, replacing or extending its paper.
 * @param {import('../app.js').ExamApp} app
 * @param {string} roomId
 * @param {{questions: object[], datasets: object[], media: object[]}} paper
 * @param {{existing?: object[], existingDatasets?: object[], onStep?: (text: string) => void}} [options]
 * @returns {Promise<object>} the PUT /questions result
 */
export async function importPaper(app, roomId, paper, { existing = [], existingDatasets = [], onStep = () => {} } = {}) {
  const datasetIds = new Map();
  const taken = new Set(existingDatasets.map((d) => String(d.name).toLowerCase()));
  for (const [index, dataset] of paper.datasets.entries()) {
    onStep(`Uploading dataset ${index + 1} of ${paper.datasets.length}…`);
    const created = await app.exams.addDataset(roomId, { name: uniqueName(dataset.name || 'dataset', taken), documents: dataset.documents });
    datasetIds.set(dataset.datasetId, created.datasetId);
  }
  const mediaRefs = new Map();
  if (paper.media.length && app.media.available) {
    for (const [index, item] of paper.media.entries()) {
      if (!item?.dataUri) continue;
      onStep(`Uploading image ${index + 1} of ${paper.media.length}…`);
      const blob = dataUriToBlob(item.dataUri);
      const file = new File([blob], item.name || 'image', { type: item.mimeType || blob.type });
      mediaRefs.set(item.id, await app.media.upload(file, roomId));
    }
  }
  onStep('Saving questions…');
  const takenIds = new Set(existing.map((q) => q.id));
  const imported = remapPaper(paper.questions, datasetIds, mediaRefs).map((q) => {
    if (!takenIds.has(q.id)) return q;
    return { ...q, id: `${q.id.slice(0, 50)}_${Math.random().toString(36).slice(2, 8)}` };
  });
  return app.exams.saveQuestions(roomId, paperPayload([...existing, ...imported]));
}
