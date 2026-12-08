// tests/_tmp_probe_audit.mjs — 一次性取证探针：打印 30 条伪造样本的真实判定
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditSealForgery } from '../core/verified_seal.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
const r = auditSealForgery(dir);
console.log(JSON.stringify({ total: r.total, missed: r.missed, pass: r.pass, cases: r.cases }, null, 1));
fs.rmSync(dir, { recursive: true, force: true });
