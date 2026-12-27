// Some Android WebViews can leave an open request pending across app suspension.
// A failed cache must not hold the draft editor or the write queue indefinitely.
export function openLocalDatabase(name: string, store: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    let abandoned = false;
    const timer = setTimeout(() => {
      abandoned = true;
      reject(new Error('本机存储暂不可用。'));
    }, 3000);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (abandoned) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => { clearTimeout(timer); reject(request.error); };
  });
}

function bounded<T>(operation: Promise<T>, ms: number, abort?: () => void) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try { abort?.(); } catch { /* already finished */ }
      reject(new Error('本机存储操作超时。'));
    }, ms);
    operation.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export function readLocal<T>(request: IDBRequest<T>) {
  return bounded(new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }), 3500);
}

export function writeLocal(db: IDBDatabase, name: string, issue: (store: IDBObjectStore) => void) {
  const tx = db.transaction(name, 'readwrite');
  return bounded(new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
    issue(tx.objectStore(name));
  }), 12000, () => tx.abort());
}
