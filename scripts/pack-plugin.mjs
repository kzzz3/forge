#!/usr/bin/env node
/**
 * FORGE // 器盒 — Zero-dependency plugin validator & packer.
 *
 * Usage:
 *   node scripts/pack-plugin.mjs <plugin-dir> [--validate-only] [--out-dir <dir>]
 *
 * Validates <plugin-dir>/manifest.json against the FORGE manifest v1 schema
 * and packages clean plugin contents into:
 *   dist-plugins/<id>-<version>.forge-plugin.zip
 *
 * Uses PowerShell Compress-Archive on Windows and `zip -r` on macOS/Linux.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const ID_REGEX = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const VERSION_REGEX = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const VALID_TYPES = new Set(['ui', 'service']);
const VALID_PLATFORMS = new Set(['windows', 'macos', 'linux']);
const VALID_PERMISSIONS = new Set([
  'storage',
  'clipboard',
  'toast',
  'notify',
  'env_doctor',
  'port_radar',
  'mnemon_read',
  'fs_fix',
  'service_proxy',
  'open_path',
]);

const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  '__pycache__',
  'data',
  'models',
  '2026',
]);

const EXCLUDED_REL_DIRS = new Set([
  'engine/src',
]);

const EXCLUDED_FILE_NAMES = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
]);

const EXCLUDED_FILE_SUFFIXES = [
  '.pyc',
  '.pyo',
  '.pyd',
  '.bak',
  '.log',
  '.tmp',
  '.forge-plugin.zip',
];

function printUsage() {
  console.log(
    [
      'Usage: node scripts/pack-plugin.mjs <plugin-dir> [options]',
      '',
      'Options:',
      '  --validate-only   Validate manifest.json and entry files without creating a zip',
      '  --out-dir <dir>   Output directory (default: dist-plugins/)',
      '  -h, --help        Show this help message',
    ].join('\n'),
  );
}

function parseArgs(argv) {
  let pluginDirArg = null;
  let validateOnly = false;
  let outDir = path.join(REPO_ROOT, 'dist-plugins');

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--validate-only') {
      validateOnly = true;
    } else if (arg === '--out-dir') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing value for --out-dir');
      }
      outDir = path.resolve(process.cwd(), next);
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length);
      if (!value) {
        throw new Error('Missing value for --out-dir');
      }
      outDir = path.resolve(process.cwd(), value);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    } else if (!pluginDirArg) {
      pluginDirArg = arg;
    } else {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
  }

  if (!pluginDirArg) {
    printUsage();
    throw new Error('Missing <plugin-dir> argument');
  }

  return {
    pluginDir: path.resolve(process.cwd(), pluginDirArg),
    validateOnly,
    outDir,
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSafeRelativePath(relPath, allowDot = false) {
  if (typeof relPath !== 'string' || relPath.length === 0) return false;
  if (relPath.includes('\0')) return false;
  if (path.isAbsolute(relPath) || path.win32.isAbsolute(relPath)) return false;
  const normalized = relPath.replace(/\\/g, '/');
  if (normalized === '.') return allowDot;
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '..')) return false;
  return true;
}

function validateManifest(manifest, pluginDir) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(manifest)) {
    return { errors: ['manifest.json root must be a JSON object'], warnings };
  }

  if (manifest.manifest_version !== 1) {
    errors.push(`manifest_version must be 1 (got ${JSON.stringify(manifest.manifest_version)})`);
  }

  if (typeof manifest.id !== 'string' || !ID_REGEX.test(manifest.id)) {
    errors.push(
      `id must match ${ID_REGEX.source} (got ${JSON.stringify(manifest.id)})`,
    );
  } else {
    const dirName = path.basename(pluginDir);
    if (dirName !== manifest.id) {
      warnings.push(
        `plugin directory name "${dirName}" differs from manifest id "${manifest.id}"`,
      );
    }
  }

  if (typeof manifest.name !== 'string' || manifest.name.trim().length === 0) {
    errors.push('name must be a non-empty string');
  }

  if (typeof manifest.version !== 'string' || manifest.version.trim().length === 0) {
    errors.push('version must be a non-empty string');
  } else if (!VERSION_REGEX.test(manifest.version)) {
    warnings.push(`version "${manifest.version}" does not follow semver (e.g. 1.0.0)`);
  }

  if (typeof manifest.type !== 'string' || !VALID_TYPES.has(manifest.type)) {
    errors.push(`type must be "ui" or "service" (got ${JSON.stringify(manifest.type)})`);
  }

  for (const boolField of ['default_enabled', 'default_autostart']) {
    if (manifest[boolField] !== undefined && typeof manifest[boolField] !== 'boolean') {
      errors.push(`${boolField} must be a boolean if provided`);
    }
  }

  if (manifest.platforms !== undefined) {
    if (!Array.isArray(manifest.platforms) || manifest.platforms.length === 0) {
      errors.push('platforms must be a non-empty array when provided');
    } else {
      for (const plat of manifest.platforms) {
        if (typeof plat !== 'string' || !VALID_PLATFORMS.has(plat)) {
          errors.push(`unsupported platform in platforms: ${JSON.stringify(plat)}`);
        }
      }
    }
  }

  if (manifest.permissions !== undefined) {
    if (!Array.isArray(manifest.permissions)) {
      errors.push('permissions must be an array of strings');
    } else {
      const seen = new Set();
      for (const perm of manifest.permissions) {
        if (typeof perm !== 'string' || !VALID_PERMISSIONS.has(perm)) {
          errors.push(
            `invalid permission ${JSON.stringify(perm)} (allowed: ${[...VALID_PERMISSIONS].join(', ')})`,
          );
        } else if (seen.has(perm)) {
          warnings.push(`duplicate permission "${perm}"`);
        }
        seen.add(perm);
      }
    }
  }

  if (manifest.type === 'ui' && (manifest.entry === undefined || manifest.entry === null)) {
    errors.push('entry is required when type is "ui"');
  }

  if (manifest.entry !== undefined && manifest.entry !== null) {
    if (!isSafeRelativePath(manifest.entry, false)) {
      errors.push(`entry must be a safe relative path (got ${JSON.stringify(manifest.entry)})`);
    } else {
      const entryPath = path.resolve(pluginDir, manifest.entry);
      const rel = path.relative(pluginDir, entryPath);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        errors.push(`entry escapes plugin directory: ${manifest.entry}`);
      } else if (!fs.existsSync(entryPath) || !fs.statSync(entryPath).isFile()) {
        errors.push(`entry file not found: ${manifest.entry}`);
      }
    }
  }

  if (manifest.type === 'service' && !isPlainObject(manifest.service)) {
    errors.push('service object is required when type is "service"');
  }

  if (manifest.service !== undefined && manifest.service !== null) {
    if (!isPlainObject(manifest.service)) {
      errors.push('service must be an object');
    } else {
      const svc = manifest.service;
      if (!isPlainObject(svc.command)) {
        errors.push('service.command must be an object mapping OS keys to argv arrays');
      } else {
        const osKeys = Object.keys(svc.command);
        if (osKeys.length === 0) {
          errors.push('service.command must define at least one platform (windows, macos, linux)');
        }
        for (const key of osKeys) {
          if (!VALID_PLATFORMS.has(key)) {
            errors.push(`service.command has unknown platform key: ${JSON.stringify(key)}`);
            continue;
          }
          const argv = svc.command[key];
          if (
            !Array.isArray(argv) ||
            argv.length === 0 ||
            !argv.every((item) => typeof item === 'string' && item.length > 0)
          ) {
            errors.push(`service.command.${key} must be a non-empty array of non-empty strings`);
          }
        }
      }

      if (svc.cwd !== undefined && !isSafeRelativePath(svc.cwd, true)) {
        errors.push(`service.cwd must be a safe relative path (got ${JSON.stringify(svc.cwd)})`);
      }

      if (svc.health_url !== undefined) {
        if (typeof svc.health_url !== 'string') {
          errors.push('service.health_url must be a string');
        } else {
          try {
            const parsed = new URL(svc.health_url);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              errors.push(`service.health_url must use http or https (got ${parsed.protocol})`);
            }
          } catch {
            errors.push(`service.health_url is not a valid URL: ${JSON.stringify(svc.health_url)}`);
          }
        }
      }

      if (svc.port !== undefined) {
        if (!Number.isInteger(svc.port) || svc.port < 1 || svc.port > 65535) {
          errors.push(`service.port must be an integer between 1 and 65535 (got ${JSON.stringify(svc.port)})`);
        }
      }

      if (svc.auto_restart !== undefined && typeof svc.auto_restart !== 'boolean') {
        errors.push('service.auto_restart must be a boolean');
      }

      if (svc.env !== undefined) {
        if (!isPlainObject(svc.env)) {
          errors.push('service.env must be an object mapping strings to strings');
        } else {
          for (const [k, v] of Object.entries(svc.env)) {
            if (typeof v !== 'string') {
              errors.push(`service.env.${k} must be a string`);
            }
          }
        }
      }
    }
  }

  if (manifest.settings_schema !== undefined) {
    if (!Array.isArray(manifest.settings_schema)) {
      errors.push('settings_schema must be an array');
    } else {
      manifest.settings_schema.forEach((field, idx) => {
        if (!isPlainObject(field)) {
          errors.push(`settings_schema[${idx}] must be an object`);
          return;
        }
        for (const reqKey of ['key', 'label', 'type']) {
          if (typeof field[reqKey] !== 'string' || field[reqKey].trim().length === 0) {
            errors.push(`settings_schema[${idx}].${reqKey} must be a non-empty string`);
          }
        }
      });
    }
  }

  return { errors, warnings };
}

function shouldExcludeDir(relPosix, name) {
  if (EXCLUDED_DIRS.has(name)) return true;
  if (EXCLUDED_REL_DIRS.has(relPosix)) return true;
  return false;
}

function shouldExcludeFile(name) {
  if (EXCLUDED_FILE_NAMES.has(name)) return true;
  if (name.startsWith('tmp_')) return true;
  const lower = name.toLowerCase();
  return EXCLUDED_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

function copyFilteredDir(srcDir, dstDir, relBase = '') {
  fs.mkdirSync(dstDir, { recursive: true });
  let fileCount = 0;

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const relPosix = relBase ? `${relBase}/${entry.name}` : entry.name;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);

    if (entry.isDirectory()) {
      if (shouldExcludeDir(relPosix, entry.name)) continue;
      fileCount += copyFilteredDir(srcPath, dstPath, relPosix);
    } else if (entry.isFile()) {
      if (shouldExcludeFile(entry.name)) continue;
      fs.copyFileSync(srcPath, dstPath);
      fileCount += 1;
    }
  }

  return fileCount;
}

function createZipArchive(stageDir, zipPath) {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  if (fs.existsSync(zipPath)) {
    fs.rmSync(zipPath, { force: true });
  }

  if (process.platform === 'win32') {
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      '$src = Join-Path $env:FORGE_STAGE \'*\'',
      'Compress-Archive -Path $src -DestinationPath $env:FORGE_DEST -CompressionLevel Optimal -Force',
    ].join('; ');
    execFileSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          FORGE_STAGE: stageDir,
          FORGE_DEST: zipPath,
        },
      },
    );
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, '.'], {
      cwd: stageDir,
      stdio: 'inherit',
    });
  }
}

function main() {
  const { pluginDir, validateOnly, outDir } = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(pluginDir) || !fs.statSync(pluginDir).isDirectory()) {
    throw new Error(`Plugin directory not found: ${pluginDir}`);
  }

  const manifestPath = path.join(pluginDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${pluginDir}`);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`Failed to parse manifest.json: ${err.message}`);
  }

  const { errors, warnings } = validateManifest(manifest, pluginDir);
  for (const w of warnings) {
    console.warn(`[warn] ${w}`);
  }
  if (errors.length > 0) {
    console.error(`[error] Manifest validation failed for ${pluginDir}:`);
    for (const e of errors) {
      console.error(`  - ${e}`);
    }
    process.exit(1);
  }

  console.log(
    `[ok] Valid manifest v1: ${manifest.id}@${manifest.version} (type: ${manifest.type})`,
  );

  if (validateOnly) {
    return;
  }

  const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-pack-'));
  const zipName = `${manifest.id}-${manifest.version}.forge-plugin.zip`;
  const zipPath = path.join(outDir, zipName);

  try {
    const fileCount = copyFilteredDir(pluginDir, stageRoot);
    createZipArchive(stageRoot, zipPath);
    const sizeKb = (fs.statSync(zipPath).size / 1024).toFixed(1);
    console.log(`[ok] Packed ${fileCount} files -> ${zipPath} (${sizeKb} KB)`);
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(`[error] ${err.message}`);
  process.exit(1);
}
