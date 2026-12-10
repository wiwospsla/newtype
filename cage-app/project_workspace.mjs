// cage-app/project_workspace.mjs — 项目目录识别 + 多项目数据物理隔离（零外部依赖，复用 core/safe_io.mjs）
// 每个项目的 config.json / tasks.jsonl / notes.json 都落在 ${dataDir}/projects/<projectId>/，互不可见。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readJsonOr, writeJsonAtomic, noteFault } from '../core/safe_io.mjs';

const MAX_CMD = 500;

/** 校验项目目录：必须真实存在且是目录，返回 realpath（防符号链接与 .. 绕路） */
export function resolveProjectDir(projectDir) {
  if (typeof projectDir !== 'string' || !projectDir.trim() || projectDir.includes('\0')) throw new Error('INVALID_PROJECT_DIR');
  const abs = path.resolve(projectDir.trim());
  let st;
  try { st = fs.statSync(abs); } catch (e) { const err = new Error('PROJECT_DIR_NOT_FOUND'); err.cause = e; throw err; }
  if (!st.isDirectory()) throw new Error('PROJECT_DIR_NOT_DIRECTORY');
  return fs.realpathSync(abs);
}

const exists = (dir, name) => fs.existsSync(path.join(dir, name));
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { return noteFault('project_workspace.readText', e, ''); } };

/** 只读扫描目录特征文件，识别语言 / 框架并推断默认构建、测试命令 */
export function detectProjectStack(projectDir) {
  const dir = resolveProjectDir(projectDir);
  const out = { projectDir: dir, language: 'unknown', languages: [], frameworks: [], markers: [], buildCommand: '', testCommand: '' };
  const add = (lang) => { if (!out.languages.includes(lang)) out.languages.push(lang); };
  const fw = (name) => { if (!out.frameworks.includes(name)) out.frameworks.push(name); };

  if (exists(dir, 'package.json')) {
    out.markers.push('package.json');
    const pkg = readJsonOr(path.join(dir, 'package.json'), {}, 'project_workspace.package');
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const ts = exists(dir, 'tsconfig.json') || 'typescript' in deps;
    if (exists(dir, 'tsconfig.json')) out.markers.push('tsconfig.json');
    add(ts ? 'TypeScript' : 'Node.js'); if (ts) add('Node.js');
    for (const [dep, name] of [['react', 'React'], ['vue', 'Vue'], ['next', 'Next'], ['vite', 'Vite'], ['express', 'Express']]) if (dep in deps) fw(name);
    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    if (typeof scripts.build === 'string' && scripts.build.trim()) out.buildCommand = 'npm run build';
    if (typeof scripts.test === 'string' && scripts.test.trim()) out.testCommand = 'npm test';
    out.scripts = { build: String(scripts.build || ''), test: String(scripts.test || '') };
  }
  if (exists(dir, 'pyproject.toml') || exists(dir, 'requirements.txt') || exists(dir, 'setup.py')) {
    for (const m of ['pyproject.toml', 'requirements.txt', 'setup.py']) if (exists(dir, m)) out.markers.push(m);
    add('Python');
    const text = ['pyproject.toml', 'requirements.txt', 'setup.py'].map((m) => readText(path.join(dir, m))).join('\n').toLowerCase();
    const has = (w) => new RegExp(`(^|[^a-z0-9_-])${w}([^a-z0-9_-]|$)`).test(text);
    if (has('pytest') || exists(dir, 'pytest.ini')) fw('pytest');
    if (has('fastapi')) fw('FastAPI');
    if (has('django')) fw('Django');
    if (!out.buildCommand && exists(dir, 'pyproject.toml')) out.buildCommand = 'python -m build';
    if (!out.testCommand) out.testCommand = out.frameworks.includes('pytest') ? 'pytest' : 'python -m unittest';
  }
  if (exists(dir, 'go.mod')) { out.markers.push('go.mod'); add('Go'); out.buildCommand = out.buildCommand || 'go build ./...'; out.testCommand = out.testCommand || 'go test ./...'; }
  if (exists(dir, 'Cargo.toml')) { out.markers.push('Cargo.toml'); add('Rust'); out.buildCommand = out.buildCommand || 'cargo build'; out.testCommand = out.testCommand || 'cargo test'; }
  if (exists(dir, 'pom.xml')) { out.markers.push('pom.xml'); add('Java'); fw('Maven'); out.buildCommand = out.buildCommand || 'mvn -q package'; out.testCommand = out.testCommand || 'mvn test'; }
  if (exists(dir, 'build.gradle') || exists(dir, 'build.gradle.kts')) { out.markers.push('build.gradle'); add('Java'); fw('Gradle'); out.buildCommand = out.buildCommand || 'gradle build'; out.testCommand = out.testCommand || 'gradle test'; }
  out.language = out.languages[0] || 'unknown';
  return out;
}

const slugOf = (dir) => (path.basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project').slice(0, 40);
export const projectIdOf = (resolvedDir) => `${slugOf(resolvedDir)}-${crypto.createHash('sha256').update(resolvedDir).digest('hex').slice(0, 8)}`;
const ID_RE = /^[a-z0-9-]{1,60}$/;

function cleanCommand(v, field) {
  const s = String(v ?? '');
  if (s.length > MAX_CMD || /[\0\r\n]/.test(s)) throw new Error(`INVALID_${field.toUpperCase()}`);
  return s.trim();
}

export function createProjectRegistry(dataDir) {
  if (!dataDir) throw new Error('createProjectRegistry: 缺少 dataDir');
  const regFile = path.join(dataDir, 'projects_registry.json');
  const projectsRoot = path.join(dataDir, 'projects');
  const load = () => {
    const r = readJsonOr(regFile, null, 'project_registry.load');
    return r && typeof r === 'object' && r.projects && typeof r.projects === 'object' ? r : { active: '', projects: {} };
  };
  const save = (reg) => writeJsonAtomic(regFile, reg);

  function getProjectDataDir(projectId) {
    const id = String(projectId || '');
    if (!ID_RE.test(id) || !load().projects[id]) throw new Error('PROJECT_NOT_FOUND');
    const dir = path.join(projectsRoot, id);
    if (path.relative(projectsRoot, dir).startsWith('..')) throw new Error('PROJECT_NOT_FOUND');
    return dir;
  }
  const view = (reg, id) => { const p = reg.projects[id]; if (!p) return null; const d = path.join(projectsRoot, id); return { ...p, dataDir: d, config: readJsonOr(path.join(d, 'config.json'), {}, 'project_registry.config'), active: reg.active === id }; };

  function openProject({ projectDir, name = '' } = {}) {
    const dir = resolveProjectDir(projectDir);
    const stack = detectProjectStack(dir);
    const id = projectIdOf(dir);
    const d = path.join(projectsRoot, id);
    fs.mkdirSync(d, { recursive: true });
    const reg = load();
    const prev = reg.projects[id];
    reg.projects[id] = { projectId: id, name: String(name || prev?.name || path.basename(dir)).slice(0, 80), projectDir: dir, stack: { language: stack.language, languages: stack.languages, frameworks: stack.frameworks, markers: stack.markers }, openedAt: new Date().toISOString() };
    reg.active = id;
    save(reg);
    const cfgFile = path.join(d, 'config.json');
    const cfg = readJsonOr(cfgFile, null, 'project_registry.config');
    if (!cfg) writeJsonAtomic(cfgFile, { buildCommand: stack.buildCommand, testCommand: stack.testCommand, detected: { buildCommand: stack.buildCommand, testCommand: stack.testCommand } });
    else writeJsonAtomic(cfgFile, { ...cfg, detected: { buildCommand: stack.buildCommand, testCommand: stack.testCommand } });
    if (!fs.existsSync(path.join(d, 'notes.json'))) writeJsonAtomic(path.join(d, 'notes.json'), { notes: '' });
    const tasksFile = path.join(d, 'tasks.jsonl');
    fs.closeSync(fs.openSync(tasksFile, 'a'));
    return { ...view(load(), id), detected: stack };
  }
  const listProjects = () => { const reg = load(); return Object.keys(reg.projects).map((id) => view(reg, id)); };
  const getActiveProject = () => { const reg = load(); return reg.active ? view(reg, reg.active) : null; };
  const getProject = (projectId) => { const reg = load(); return ID_RE.test(String(projectId || '')) ? view(reg, String(projectId)) : null; };

  function updateProjectConfig(projectId, { buildCommand, testCommand, notes } = {}) {
    const d = getProjectDataDir(projectId);
    const cfgFile = path.join(d, 'config.json');
    const cfg = readJsonOr(cfgFile, {}, 'project_registry.config');
    if (buildCommand !== undefined) cfg.buildCommand = cleanCommand(buildCommand, 'buildCommand');
    if (testCommand !== undefined) cfg.testCommand = cleanCommand(testCommand, 'testCommand');
    cfg.updatedAt = new Date().toISOString();
    writeJsonAtomic(cfgFile, cfg);
    if (notes !== undefined) writeJsonAtomic(path.join(d, 'notes.json'), { notes: String(notes).slice(0, 20000) });
    return { ...getProject(projectId), notes: readJsonOr(path.join(d, 'notes.json'), { notes: '' }, 'project_registry.notes').notes };
  }
  return { openProject, listProjects, getActiveProject, getProject, updateProjectConfig, getProjectDataDir };
}
