/**
 * Offline copies of boards live in IndexedDB, one database per user and board.
 * Names are also recorded in localStorage so they can be wiped on sign-out even
 * in browsers without indexedDB.databases().
 */

const PREFIX = "boardsync:";
const REGISTRY = "boardsync:local-boards";

export function localBoardName(userId: number, boardId: string): string {
  return `${PREFIX}${userId}:${boardId}`;
}

function registry(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(REGISTRY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((n): n is string => typeof n === "string" && n.startsWith(PREFIX)) : [];
  } catch {
    return [];
  }
}

export function rememberLocalBoard(name: string): void {
  try {
    const names = new Set(registry());
    names.add(name);
    localStorage.setItem(REGISTRY, JSON.stringify([...names]));
  } catch {
    // Private mode or storage disabled: nothing to remember, nothing persisted either.
  }
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearLocalBoard(name: string): Promise<void> {
  await deleteDatabase(name);
  try {
    localStorage.setItem(REGISTRY, JSON.stringify(registry().filter((n) => n !== name)));
  } catch {
    // ignore
  }
}

export async function clearAllLocalBoards(): Promise<void> {
  const names = new Set(registry());
  try {
    const listed = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
    for (const db of listed) if (db.name?.startsWith(PREFIX)) names.add(db.name);
  } catch {
    // databases() unsupported; the registry still covers what this app created.
  }
  await Promise.all([...names].map(deleteDatabase));
  try {
    localStorage.removeItem(REGISTRY);
  } catch {
    // ignore
  }
}
