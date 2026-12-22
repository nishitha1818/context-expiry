import fs from 'node:fs';
import path from 'node:path';
import { ContextFile } from './types';

/** Plain repo-relative names only; reject traversal, absolute paths and wildcards. */
export function relativeName(value: string): string | undefined {
  const name = value.replace(/^\.\//, '').replace(/\/$/, '');
  if (
    !name ||
    name.includes('`') ||
    /[\\:*?<>|"\x00-\x1f]/.test(name) ||
    name.startsWith('/') ||
    name.split('/').some(part => !part || part === '..' || part === '.')
  )
    return;
  return name;
}
/** The same relative path grammar, allowing only the supported glob metacharacters. */
export function globName(value: string): string | undefined {
  if (!/[*?]/.test(value) || /[\[\]{}]/.test(value)) return;
  if (!relativeName(value.replace(/[*?]/g, 'x'))) return;
  return value.replace(/^\.\//, '').replace(/\/$/, '');
}

export type Entry = 'file' | 'directory' | 'missing' | 'unsupported';
/** Never dereference symlinks inside the scan root. */
export function entry(root: string, name: string): Entry {
  const clean = relativeName(name);
  if (!clean) return 'unsupported';
  let current = root;
  const parts = clean.split('/');
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    try {
      const info = fs.lstatSync(current);
      if (info.isSymbolicLink()) return 'unsupported';
      if (i === parts.length - 1) return info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'unsupported';
      if (!info.isDirectory()) return 'missing';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing';
      throw err;
    }
  }
  return 'unsupported';
}
export function readRepoFile(root: string, name: string): string | undefined {
  const kind = entry(root, name);
  if (kind === 'missing') return;
  if (kind !== 'file') throw new Error(`Cannot read ${name}: expected a regular repository file (no symlinks).`);
  const bytes = fs.readFileSync(path.join(root, name));
  // Reject malformed UTF-8 instead of silently corrupting a file during a fix.
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`Cannot read ${name}: invalid UTF-8.`);
  }
}
export interface SkippedFile {
  name: string;
  reason: string;
}
export interface Discovery {
  files: ContextFile[];
  skipped: SkippedFile[];
}

/**
 * Resolve an instruction file that is itself a symlink (e.g. CLAUDE.md -> AGENTS.md).
 * Only the last path component may be a link, and the target must be a regular
 * file inside the scan root. Returns the target's repo-relative name, or a reason.
 */
function resolveLink(root: string, name: string): { target: string } | { reason: string } | undefined {
  const clean = relativeName(name);
  if (!clean) return;
  const parts = clean.split('/');
  const parent = parts.slice(0, -1).join('/');
  if (parent && entry(root, parent) !== 'directory') return;
  const full = path.join(root, clean);
  let info: fs.Stats;
  try {
    info = fs.lstatSync(full);
  } catch {
    return;
  }
  if (!info.isSymbolicLink()) return;
  let real: string;
  try {
    real = fs.realpathSync(full);
  } catch {
    return { reason: 'broken symlink' };
  }
  const rel = path.relative(fs.realpathSync(root), real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { reason: 'symlink points outside the repository' };
  const target = rel.split(path.sep).join('/');
  if (entry(root, target) !== 'file') return { reason: `symlink target ${target} is not a regular file` };
  return { target };
}

/** Directories never searched in recursive mode (dependencies, build output, VCS). */
export const DEFAULT_EXCLUDES = [
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  'target',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.gradle',
  '.idea',
];
const MAX_DIRECTORIES = 20000;
const MAX_RULE_DEPTH = 8;

/** Match one path component without a regex or recursion on the filename. */
function matchComponent(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let retry = 0;
  while (n < name.length) {
    if (pattern[p] === '*') {
      star = p++;
      retry = n;
    } else if (pattern[p] === '?' || pattern[p] === name[n]) {
      p++;
      n++;
    } else if (star >= 0) {
      p = star + 1;
      n = ++retry;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

/**
 * Check a validated pattern inside the repository. Undefined means the scan was
 * incomplete, not that the pattern is stale. Never follow a symlink, even for a
 * literal segment; wildcard discovery respects the recursive scan exclusions.
 */
export function globExists(root: string, value: string, exclude: string[] = []): boolean | undefined {
  const clean = globName(value);
  if (!clean || clean.length > 4096) return;
  const parts = clean.split('/');
  const directoriesOnly = value.endsWith('/');
  const skipNames = new Set(DEFAULT_EXCLUDES);
  const skipPaths = new Set(exclude);
  const stack: { name: string; index: number }[] = [{ name: '', index: 0 }];
  const seen = new Set<string>();
  let incomplete = false;
  while (stack.length) {
    const { name, index } = stack.pop()!;
    const key = index + ':' + name;
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > MAX_DIRECTORIES) return;
    const kind = name ? entry(root, name) : 'directory';
    if (index === parts.length) {
      if (kind === 'directory' || (!directoriesOnly && kind === 'file')) return true;
      continue;
    }
    if (kind !== 'directory') continue;
    const part = parts[index];
    if (!/[*?]/.test(part)) {
      stack.push({ name: join(name, part), index: index + 1 });
      continue;
    }
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(path.join(root, name), { withFileTypes: true });
    } catch {
      incomplete = true;
      continue;
    }
    for (const item of items) {
      if (!item.isDirectory() && !item.isFile()) continue;
      const child = join(name, item.name);
      if (item.isDirectory() && (skipNames.has(item.name) || skipPaths.has(child))) continue;
      if (part === '**') {
        if (item.isDirectory()) stack.push({ name: child, index });
        else if (index + 1 === parts.length) stack.push({ name: child, index: index + 1 });
      } else if (matchComponent(part, item.name)) {
        stack.push({ name: child, index: index + 1 });
      }
    }
    // Check the zero-component branch before exploring deeper directories.
    if (part === '**') stack.push({ name, index: index + 1 });
  }
  return incomplete ? undefined : false;
}

export interface DiscoveryOptions {
  /** Also find instruction files in subdirectories (monorepos). */
  recursive?: boolean;
  /** Extra repo-relative directories to skip in recursive mode. */
  exclude?: string[];
}

/**
 * The directory an instruction file governs: its own folder, except that
 * `.cursor/rules/**` and `.github/copilot-instructions.md` belong to the folder
 * that contains `.cursor` / `.github`. '' is the repository root.
 */
export function scopeOf(name: string): string {
  const parts = name.split('/');
  const cursor = parts.findIndex((p, i) => p === '.cursor' && parts[i + 1] === 'rules');
  if (cursor >= 0) return parts.slice(0, cursor).join('/');
  if (
    parts.length >= 2 &&
    parts[parts.length - 2] === '.github' &&
    parts[parts.length - 1] === 'copilot-instructions.md'
  ) {
    return parts.slice(0, -2).join('/');
  }
  return parts.slice(0, -1).join('/');
}

const join = (dir: string, name: string) => (dir ? dir + '/' + name : name);

/** Cursor rule files (*.mdc) under a rules directory, sorted, without following symlinks. */
function ruleFiles(root: string, dir: string, depth = 0): string[] {
  if (depth > MAX_RULE_DEPTH || entry(root, dir) !== 'directory') return [];
  const found: string[] = [];
  let items: fs.Dirent[];
  try {
    items = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  } // unreadable: skip, as in the recursive walk
  for (const item of items.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = join(dir, item.name);
    if (item.isDirectory()) found.push(...ruleFiles(root, rel, depth + 1));
    else if (item.isFile() && item.name.endsWith('.mdc')) found.push(rel);
    else if (item.isSymbolicLink() && item.name.endsWith('.mdc')) found.push(rel); // resolved like any symlinked file
  }
  return found;
}

/** Expand configured names: a trailing '/' means "all *.mdc rule files in this directory". */
function expand(root: string, names: string[]): string[] {
  return names.flatMap(name => (name.endsWith('/') ? ruleFiles(root, name.slice(0, -1)) : [name]));
}

/** Subdirectories (repo-relative, sorted) that may hold nested instruction files. */
function subdirectories(root: string, exclude: string[]): string[] {
  const skipNames = new Set(DEFAULT_EXCLUDES);
  const skipPaths = new Set(exclude);
  const result: string[] = [];
  const queue = [''];
  // Index-based breadth-first walk: Array#shift is O(n) and makes large trees quadratic.
  for (let head = 0; head < queue.length; head++) {
    const dir = queue[head];
    if (head >= MAX_DIRECTORIES) {
      throw new Error(`Recursive scan stopped after ${MAX_DIRECTORIES} directories; add large folders to "exclude".`);
    }
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of items.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      // Real directories only: never follow symlinked directories out of the tree.
      if (!item.isDirectory() || skipNames.has(item.name)) continue;
      const rel = join(dir, item.name);
      if (skipPaths.has(rel)) continue;
      if (item.name === '.cursor') continue; // rule directories are handled per scope
      result.push(rel);
      queue.push(rel);
    }
  }
  return result;
}

export function discoverAll(root: string, names: string[], options: DiscoveryOptions = {}): Discovery {
  const files: ContextFile[] = [];
  const skipped: SkippedFile[] = [];
  const seen = new Set<string>();
  let candidates = expand(root, names);
  if (options.recursive) {
    // Per-directory names: plain file names, plus rule directories such as `.cursor/rules/`.
    // Root-anchored entries like `.github/copilot-instructions.md` stay root-only.
    const local = names.filter(n => !n.includes('/') || /^\.cursor\/rules\/?$/.test(n));
    for (const dir of subdirectories(root, options.exclude ?? [])) {
      candidates = candidates.concat(
        expand(
          root,
          local.map(n => join(dir, n)),
        ),
      );
    }
  }
  const wanted = new Set(candidates);
  for (const name of candidates) {
    const kind = entry(root, name);
    if (kind === 'missing') continue;
    if (kind === 'unsupported') {
      const link = resolveLink(root, name);
      if (link && 'reason' in link) {
        skipped.push({ name, reason: link.reason });
        continue;
      }
      if (link) {
        // Scan the real file once, under its real name, so findings and fixes point at it.
        const alias = seen.has(link.target) || (wanted.has(link.target) && entry(root, link.target) === 'file');
        if (alias) {
          skipped.push({ name, reason: `symlink to ${link.target}, which is scanned directly` });
          continue;
        }
        files.push({ name: link.target, content: readRepoFile(root, link.target)! });
        seen.add(link.target);
        skipped.push({ name, reason: `symlink; scanned as ${link.target}` });
        continue;
      }
    }
    if (seen.has(name)) continue;
    const content = readRepoFile(root, name);
    if (content !== undefined) {
      files.push({ name, content });
      seen.add(name);
    }
  }
  return { files, skipped };
}
export function discover(root: string, names: string[], options: DiscoveryOptions = {}): ContextFile[] {
  return discoverAll(root, names, options).files;
}
/** Only correct a unique case mismatch in each directory, no fuzzy suggestions. */
export function caseCorrection(root: string, value: string): string | undefined {
  const clean = relativeName(value);
  if (!clean) return;
  let current = root;
  const actual: string[] = [];
  for (const part of clean.split('/')) {
    const items = fs.readdirSync(current);
    const matches = items.filter(item => item.toLowerCase() === part.toLowerCase());
    if (matches.length !== 1) return;
    actual.push(matches[0]);
    const kind = entry(root, actual.join('/'));
    if (kind === 'missing' || kind === 'unsupported') return;
    current = path.join(current, matches[0]);
    if (actual.length < clean.split('/').length && kind !== 'directory') return;
  }
  const corrected = actual.join('/');
  if (corrected === clean || (value.endsWith('/') && entry(root, corrected) !== 'directory')) return;
  return (value.startsWith('./') ? './' : '') + corrected + (value.endsWith('/') ? '/' : '');
}
