import { projectPathKey } from './hiddenProjects';

export function isAbsoluteHostPath(value: string): boolean {
  return value.startsWith('/') || /^[a-z]:[\\/]/i.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value);
}

export function projectCatalog(projects: { path: string; name: string }[]) {
  const labels = new Map<string, string>();
  for (const project of projects) {
    const key = projectPathKey(project.path);
    const name = project.name.trim();
    if (!key || !name) continue;
    // A path shared by different projects is not enough to identify either.
    labels.set(key, labels.has(key) && labels.get(key) !== name ? '' : name);
  }
  return labels;
}
