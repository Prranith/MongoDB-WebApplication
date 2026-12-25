/**
 * The exam's datasets (presenter, MVP): the tables / collections query
 * questions run on. Validates and uploads a JSON or CSV file, deletes a
 * dataset (explaining when questions still use it) and reads its schema.
 * The list is an observable Store; prompts and toasts go through the
 * injected `ui` port, so this class stays DOM-free and testable.
 */
import { Store } from '../../../core/store.js';
import { datasetName, parseDatasetFile } from '../model/csv.js';

export const MAX_DATASET_BYTES = 20 * 1024 * 1024;

export class DatasetManager {
  #exams;
  #roomId;
  #ui;
  #onChange;

  /**
   * @param {{exams: object, roomId: string, datasets: object[], ui: import('../views/shared/ui-port.js').UiPort,
   *          onChange?: (datasets: object[]) => void}} deps
   */
  constructor({ exams, roomId, datasets, ui, onChange = () => {} }) {
    this.#exams = exams;
    this.#roomId = roomId;
    this.#ui = ui;
    this.#onChange = onChange;
    this.state = new Store({ datasets: [...datasets] });
  }

  get datasets() { return this.state.get('datasets'); }
  find(id) { return this.datasets.find((d) => d.datasetId === id); }

  /** Validate, name and upload a picked file; resolves the new dataset or null. */
  async upload(file) {
    if (!file) return null;
    const documents = await this.#documents(file);
    if (!documents) return null;
    const name = await this.#ui.prompt('Dataset name', { value: datasetName(file.name).replace(/[^A-Za-z0-9_]/g, '_'), confirmLabel: 'Upload' });
    if (!name?.trim()) return null;
    try {
      const created = await this.#exams.addDataset(this.#roomId, { name: name.trim(), documents });
      this.#changed([...this.datasets, created]);
      this.#ui.toast(`Uploaded ${created.name}: ${created.docCount} rows.`, { kind: 'success' });
      return created;
    } catch (error) {
      this.#ui.toastError(error);
      return null;
    }
  }

  async #documents(file) {
    if (file.size > MAX_DATASET_BYTES) {
      this.#ui.toast('Dataset files can be at most 20 MB.', { kind: 'error' });
      return null;
    }
    let documents;
    try {
      documents = parseDatasetFile(file.name, await file.text());
    } catch {
      this.#ui.toast('That file is not valid JSON or CSV.', { kind: 'error' });
      return null;
    }
    if (!documents.length) {
      this.#ui.toast('The file has no rows.', { kind: 'warning' });
      return null;
    }
    return documents;
  }

  /** Confirm and delete; resolves true when it was deleted. */
  async remove(id) {
    const dataset = this.find(id);
    if (!dataset || !await this.#ui.confirm(`Delete ${dataset.name}?`, 'Questions can no longer use it.', { confirmLabel: 'Delete', danger: true })) return false;
    try {
      await this.#exams.removeDataset(this.#roomId, id);
      this.#changed(this.datasets.filter((d) => d.datasetId !== id));
      return true;
    } catch (error) {
      if (error?.code === 'DATASET_IN_USE') {
        const ids = error.details?.questionIds ?? [];
        this.#ui.toast(`${dataset.name} is used by ${ids.length || 'some'} question(s). Unselect it there first.`, { kind: 'error' });
      } else {
        this.#ui.toastError(error);
      }
      return false;
    }
  }

  /** The dataset's inferred schema and sample rows. */
  schema(id) { return this.#exams.datasetSchema(this.#roomId, id); }

  #changed(datasets) {
    this.state.set({ datasets });
    this.#onChange(datasets);
  }
}
