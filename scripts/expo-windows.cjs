// Expo's absolute Android package glob can walk the whole drive on Windows.
// Anchor only that lookup to the project and skip directory junctions.
const path = require('node:path');
const glob = require('tinyglobby');
const globSync = glob.globSync;
const root = process.cwd();
glob.globSync = function (pattern, options) {
  if (process.platform === 'win32' && typeof pattern === 'string' && pattern.startsWith(path.join(root, 'android') + '\\')) {
    const relative = path.relative(root, pattern).replaceAll('\\', '/');
    return globSync(relative, { ...options, cwd: root, absolute: true, followSymbolicLinks: false });
  }
  return globSync(pattern, options);
};
