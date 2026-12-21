import assert from 'node:assert/strict';
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_FUNCTIONS = resolve(
  ROOT,
  'talib/ta_codegen/output/ts/library/src/func',
);
const BUNDLES = resolve(ROOT, 'ts');

function indicatorNames(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => entry.name.slice(0, -'.ts'.length))
    .sort();
}

function bundleNames(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => existsSync(resolve(directory, entry.name, 'index.ts')))
    .map((entry) => entry.name)
    .sort();
}

function typescriptFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...typescriptFiles(path));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(path);
    }
  }
  return files;
}

function moduleSpecifiers(source, file) {
  const specifiers = [];
  const declarations = [
    /^[ \t]*(?:import|export)\b[^\r\n]*?\bfrom[ \t]*(['"])([^'"\r\n]+)\1/gm,
    /^[ \t]*import[ \t]*(['"])([^'"\r\n]+)\1/gm,
  ];

  for (const expression of declarations) {
    for (const match of source.matchAll(expression)) {
      specifiers.push({ specifier: match[2], file });
    }
  }

  // Dynamic imports and CommonJS requires must use literal paths so the test
  // can prove that their targets are included in this bundle.
  for (const match of source.matchAll(/\b(?:import|require)\s*\(([^)]*)\)/g)) {
    const argument = match[1].trim();
    const literal = /^(['"])([^'"]+)\1$/.exec(argument);
    assert.ok(
      literal,
      `${file}: non-literal dynamic module path cannot be verified: ${argument}`,
    );
    specifiers.push({ specifier: literal[2], file });
  }

  return specifiers;
}

function isWithin(directory, path) {
  const pathFromDirectory = relative(directory, path);
  return (
    pathFromDirectory === '' ||
    (pathFromDirectory !== '..' &&
      !pathFromDirectory.startsWith(`..${sep}`) &&
      !isAbsolute(pathFromDirectory))
  );
}

test('generated indicator folders match the complete source indicator list', () => {
  assert.deepEqual(
    bundleNames(BUNDLES),
    indicatorNames(SOURCE_FUNCTIONS),
    'every generated indicator must have exactly one top-level bundle',
  );
});

test('every indicator bundle contains its complete, local TypeScript dependency graph', () => {
  for (const name of indicatorNames(SOURCE_FUNCTIONS)) {
    const bundleRoot = realpathSync(resolve(BUNDLES, name));
    const entryPoint = resolve(bundleRoot, 'index.ts');
    const packageFile = resolve(bundleRoot, 'package.json');

    assert.ok(existsSync(entryPoint), `${name}: missing index.ts`);
    assert.ok(existsSync(packageFile), `${name}: missing package.json`);
    assert.equal(
      JSON.parse(readFileSync(packageFile, 'utf8')).type,
      'module',
      `${name}: bundle must be loadable as an ES module`,
    );

    const files = typescriptFiles(bundleRoot).map((file) => realpathSync(file));
    const fileSet = new Set(files);
    assert.ok(fileSet.has(realpathSync(entryPoint)), `${name}: entry point not in bundle`);

    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      for (const { specifier } of moduleSpecifiers(source, file)) {
        assert.ok(
          specifier.startsWith('.'),
          `${name}: external import ${JSON.stringify(specifier)} in ${file}`,
        );

        const target = resolve(dirname(file), specifier);
        assert.ok(
          isWithin(bundleRoot, target),
          `${name}: import escapes its bundle: ${file} -> ${specifier}`,
        );
        assert.ok(
          existsSync(target) && statSync(target).isFile(),
          `${name}: missing imported file: ${file} -> ${specifier}`,
        );
        assert.ok(
          fileSet.has(realpathSync(target)),
          `${name}: imported file is not part of this bundle: ${specifier}`,
        );
      }
    }
  }
});

test('every indicator entry point loads without relying on another bundle', async () => {
  for (const name of indicatorNames(SOURCE_FUNCTIONS)) {
    const entryPoint = resolve(BUNDLES, name, 'index.ts');
    await assert.doesNotReject(
      import(pathToFileURL(entryPoint).href),
      `${name}: entry point must load with only its own bundle`,
    );
  }
});
