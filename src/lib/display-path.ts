/**
 * A path as the person reads it. Windows hands back canonical paths with the extended-length
 * prefix (`\\?\C:\Users\…`, `\\?\UNC\server\share\…`); it is noise on screen. Only what is shown
 * changes: the stored path, and the identity of a kubeconfig source built from it, keep the prefix.
 * Device paths that are not a drive or a share (`\\?\Volume{…}`, `\\.\pipe\…`) stay as they are.
 */
export function displayPath(path: string): string {
  if (/^\\\\\?\\UNC\\/i.test(path)) return `\\\\${path.slice(8)}`;
  if (/^\\\\\?\\[A-Za-z]:\\/.test(path)) return path.slice(4);
  return path;
}
