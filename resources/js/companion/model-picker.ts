type ModelHandle = (FileSystemFileHandle | FileSystemDirectoryHandle) & {
    queryPermission(): Promise<PermissionState>;
    requestPermission(): Promise<PermissionState>;
};

const pickers = window as Window & {
    showOpenFilePicker?: (options: {
        types: { description: string; accept: Record<string, string[]> }[];
    }) => Promise<ModelHandle[]>;
    showDirectoryPicker?: () => Promise<ModelHandle>;
};

export async function pickModel(folder: boolean) {
    if (folder) return pickers.showDirectoryPicker?.();
    const selected = await pickers.showOpenFilePicker?.({
        types: [{ description: 'GGUF model', accept: { 'application/octet-stream': ['.gguf'] } }],
    });
    return selected?.[0];
}

export async function modelFiles(handle: ModelHandle) {
    if (handle.kind === 'file') return [await handle.getFile()];
    const files: File[] = [];
    for await (const item of handle.values()) {
        if (item.kind === 'file' && /\.(gguf|onnx|bin|txt)$/i.test(item.name)) {
            files.push(await (item as FileSystemFileHandle).getFile());
        }
    }
    return files;
}

// Store the file system reference only. Each browser profile keeps its own selection.
async function modelStore(handle?: ModelHandle | null): Promise<ModelHandle | undefined> {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('yuna-model', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('handles');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
    });
    try {
        return await new Promise((resolve, reject) => {
            const transaction = database.transaction('handles', handle === undefined ? 'readonly' : 'readwrite');
            const store = transaction.objectStore('handles');
            const request = handle === undefined ? store.get('last') : handle ? store.put(handle, 'last') : store.delete('last');
            transaction.oncomplete = () => resolve(handle === undefined ? request.result : undefined);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally {
        database.close();
    }
}

export const savedModel = () => modelStore();
export const rememberModel = (handle: ModelHandle | null) => modelStore(handle);
export type { ModelHandle };

// A blocked storage preference should never prevent a manual connection.
export function pcPreference(usePc?: boolean) {
    try {
        if (usePc === true) localStorage.setItem('yuna-use-pc', 'yes');
        if (usePc === false) localStorage.removeItem('yuna-use-pc');
        return localStorage.getItem('yuna-use-pc') === 'yes';
    } catch {
        return false;
    }
}
