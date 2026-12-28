const STORE = "images";
const MAX_IMAGES = 40;

interface SavedImage {
  readonly key: string;
  readonly savedAt: number;
  readonly blob: Blob;
}

async function withImages<A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A>,
): Promise<A> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("t3code:turn-proof-images", 1);
    open.onupgradeneeded = () =>
      open.result.createObjectStore(STORE, { keyPath: "key" }).createIndex("savedAt", "savedAt");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    const transaction = db.transaction(STORE, mode);
    const request = use(transaction.objectStore(STORE));
    return await new Promise<A>((resolve, reject) => {
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function loadProofImage(key: string): Promise<Blob | undefined> {
  const image: SavedImage | undefined = await withImages("readonly", (store) => store.get(key));
  return image?.blob;
}

export async function saveProofImage(key: string, blob: Blob): Promise<void> {
  await withImages("readwrite", (store) => {
    const write = store.put({ key, savedAt: Date.now(), blob } satisfies SavedImage);
    const oldest = store.index("savedAt").getAllKeys();
    oldest.onsuccess = () => {
      for (const key of oldest.result.slice(0, Math.max(0, oldest.result.length - MAX_IMAGES))) {
        store.delete(key);
      }
    };
    return write;
  });
}
