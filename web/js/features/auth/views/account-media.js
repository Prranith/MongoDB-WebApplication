/**
 * Reading a picked image file in the browser (the `readFile` port of the
 * ProfileImagePresenter). The checks and the save live in the presenter.
 */

/** Read a File as a data URL. */
export function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(file);
  });
}
