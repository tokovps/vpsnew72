'use strict';

const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const requiredFiles = [
  'package.json',
  'package-lock.json',
  'src/app.js',
  'src/Bot.js',
  'src/config/index.js',
  'src/config/database.js',
];

for (const relative of requiredFiles) {
  const absolute = path.join(root, relative);
  if (!fs.existsSync(absolute)) {
    throw new Error(`Render preflight failed: missing ${relative}`);
  }
}

const pkg = require(path.join(root, 'package.json'));
for (const dependency of Object.keys(pkg.dependencies || {})) {
  try {
    require.resolve(dependency, { paths: [root] });
  } catch (error) {
    throw new Error(`Render preflight failed: runtime dependency ${dependency} is not installed`);
  }
}

const builtins = new Set(Module.builtinModules.flatMap((name) => [name, name.replace(/^node:/, '')]));
const sourceFiles = [];
function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && entry.name.endsWith('.js')) sourceFiles.push(full);
  }
}
walk(path.join(root, 'src'));

const missingImports = [];
for (const file of sourceFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const requirePattern = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const match of text.matchAll(requirePattern)) {
    const request = match[1];
    if (request.startsWith('.') || request.startsWith('/') || builtins.has(request)) continue;
    try {
      require.resolve(request, { paths: [path.dirname(file), root] });
    } catch (error) {
      missingImports.push(`${path.relative(root, file)} -> ${request}`);
    }
  }
}

if (missingImports.length) {
  throw new Error(`Render preflight failed: unresolved runtime imports:\n${missingImports.join('\n')}`);
}

const major = Number(process.versions.node.split('.')[0]);
if (major < 20 || major >= 23) {
  throw new Error(`Unsupported Node.js ${process.versions.node}; use Node 20.x or 22.x`);
}

console.log(`Render preflight PASS (Node ${process.versions.node}, ${sourceFiles.length} source files, ${Object.keys(pkg.dependencies || {}).length} runtime dependencies).`);
