import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";

function canonical(path: string): string {
  try { return realpathSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    try { lstatSync(path); } catch (missing) {
      if ((missing as NodeJS.ErrnoException).code !== "ENOENT") throw missing;
      return resolve(canonical(dirname(path)), basename(path));
    }
    throw error;
  }
}

export function protectedPath(path: string, cwd: string, home: string | undefined, roots: readonly string[]): boolean {
  if (path.startsWith("~/") && home) path = resolve(home, path.slice(2));
  const target = resolve(cwd, path);
  const inside = (base: string, file: string) => {
    const rest = relative(base, file);
    return rest !== ".." && !rest.startsWith(`..${sep}`) && resolve(base, rest) === file;
  };
  return roots.some((root) => inside(root, target) || inside(canonical(root), canonical(target)));
}
