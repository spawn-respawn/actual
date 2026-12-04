import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

function readManifest(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (cause) {
    throw new Error(`Could not read ${path}`, { cause });
  }
}
const manifests = new Map(
  readdirSync('packages', { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => `packages/${entry.name}/package.json`)
    .filter(path => existsSync(path))
    .map(path => [path, readManifest(path)]),
);
const versions = new Map(
  [...manifests.values()].map(({ name, version }) => [name, version ?? '*']),
);
manifests.set('package.json', readManifest('package.json'));

const sync = process.argv.includes('--sync');
const ranges = new Map();
for (const [path, manifest] of manifests) {
  for (const field of ['dependencies', 'devDependencies']) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      if (versions.has(name)) {
        const version = versions.get(name);
        if (sync) {
          manifest[field][name] = version;
        } else if (range !== version) {
          console.error(
            `${path}: ${name} must use the local version ${version}`,
          );
          process.exitCode = 1;
        }
        continue;
      }
      if (sync) continue;
      if (!ranges.has(name)) ranges.set(name, new Map());
      ranges.get(name).set(path, range);
    }
  }
  if (sync) {
    const contents = JSON.stringify(manifest, null, 2) + '\n';
    if (contents !== readFileSync(path, 'utf8')) writeFileSync(path, contents);
  }
}

for (const [name, workspaces] of ranges) {
  if (new Set(workspaces.values()).size > 1) {
    console.error(`${name} uses inconsistent versions:`);
    for (const [path, range] of workspaces) {
      console.error(`  ${path}: ${range}`);
    }
    process.exitCode = 1;
  }
}
