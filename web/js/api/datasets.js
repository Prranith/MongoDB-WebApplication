/** Client for the shared practice datasets (/api/v1/datasets). Public. */
export class DatasetsApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /** {items: [{name, documentCount}], total} */
  list() {
    return this.#http.get('/api/v1/datasets');
  }
}
