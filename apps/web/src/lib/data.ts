// Tiny cross-page event bus so the sidebar refreshes when meetings/projects change.
type Topic = "meetings" | "projects";
const listeners: Record<Topic, Set<() => void>> = { meetings: new Set(), projects: new Set() };

export function emit(topic: Topic) {
  listeners[topic].forEach((fn) => fn());
}

export function subscribe(topic: Topic, fn: () => void): () => void {
  listeners[topic].add(fn);
  return () => listeners[topic].delete(fn);
}
