// What makes a runtime version directory usable, and which versions a launch may prune. The app
// cannot test ArkTS, so these rules live in plain TypeScript and run in vitest.

export const VERSION_FILE = '.version';
export const HOST_SCRIPT = 'host.mjs';

// A matching marker alone proves nothing: a packaged or interrupted tree can lose the host entry
// the launcher runs while the marker and both directories survive.
export function runtimeComplete(
  version: string,
  marker: string | null,
  hasWeb: boolean,
  hasBackend: boolean,
  hasHostScript: boolean
): boolean {
  return marker !== null && marker.trim() === version && hasWeb && hasBackend && hasHostScript;
}

// The version being exported, the one `current` named before this launch, and the one a live host
// reports: its detached core and daemon still execute from that directory.
export function versionsToKeep(version: string, previous: string, running: string): string[] {
  const keep: string[] = [];
  for (const name of [version, previous, running]) {
    if (name !== '' && !keep.includes(name)) keep.push(name);
  }
  return keep;
}
