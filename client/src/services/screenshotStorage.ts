const DATABASE_NAME = 'website-screenshot-captures';
const DATABASE_VERSION = 1;
const STORE_NAME = 'screenshots';

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (!('indexedDB' in window)) {
    return Promise.reject(new Error('This browser does not support persistent screenshot storage.'));
  }
  let currentPromise = databasePromise;
  if (!currentPromise) {
    currentPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open screenshot storage.'));
      request.onblocked = () => reject(new Error('Screenshot storage is blocked by another browser tab.'));
    }).catch((error: unknown) => {
      databasePromise = undefined;
      throw error;
    });
    databasePromise = currentPromise;
  }
  return currentPromise;
}

export async function saveCaptureScreenshot(id: string, screenshot: Blob): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put(screenshot, id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Could not save screenshot.'));
    transaction.onabort = () => reject(transaction.error || new Error('Screenshot storage quota may be full.'));
  });
}

export async function getCaptureScreenshot(id: string): Promise<Blob | undefined> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result as Blob | undefined);
    request.onerror = () => reject(request.error || new Error('Could not load saved screenshot.'));
  });
}

export async function deleteCaptureScreenshots(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    ids.forEach((id) => store.delete(id));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Could not delete saved screenshots.'));
    transaction.onabort = () => reject(transaction.error || new Error('Could not delete saved screenshots.'));
  });
}
