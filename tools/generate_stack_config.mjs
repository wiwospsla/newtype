// tools/generate_stack_config.mjs — 成熟开源壳一键拼贴配置器（零外部依赖 · <=100 行）
// 一次输出 Cherry Studio / Claude Code(MCP) / Open WebUI 三份可复制粘贴的挂载配置。
// 绝不写入任何 API Key 明文：key 字段一律留空串，由使用者在各自客户端里自己填。
// CLI：node tools/generate_stack_config.mjs [--base-url <url>] [--root <newtypeRoot>] [--data <dataDir>]  → 直接打印 JSON
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const fwd = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');

const DEFAULT_ROOT = path.resolve(path.dirname(HERE), '..');

export function buildStackConfigs({ baseUrl = 'http://127.0.0.1:18900/v1', newtypeRoot = DEFAULT_ROOT, dataDir = path.join(newtypeRoot, 'data') } = {}) {
  const url = String(baseUrl).replace(/\/+$/, '');
  const mcpEntry = `${fwd(newtypeRoot)}/tools/mcp_server.mjs`;
  const data = fwd(dataDir);
  return {
    // Cherry Studio：设置 → 模型服务 → 添加自定义 OpenAI 兼容提供商；MCP 设置里再加下面的 stdio 服务
    cherryStudio: {
      provider: { id: 'newtype-cage', name: 'newtype-cage', type: 'openai', apiHost: url, apiKey: '' },
      mcpServer: { name: 'newtype-cage', type: 'stdio', command: 'node', args: [mcpEntry, data] },
    },
    // Claude Code：写入项目 .mcp.json（或 `claude mcp add` 对应的同形配置）
    claudeCodeMcp: { mcpServers: { 'newtype-cage': { command: 'node', args: [mcpEntry, data] } } },
    // Open WebUI：管理员面板 → 设置 → 外部连接 → 添加 OpenAI 连接；或用下面的环境变量启动
    openWebUI: {
      connection: { url, key: '' },
      env: { ENABLE_OPENAI_API: 'true', OPENAI_API_BASE_URL: url, OPENAI_API_KEY: '' },
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const opts = {};
  if (arg('--base-url')) opts.baseUrl = arg('--base-url');
  if (arg('--root')) opts.newtypeRoot = arg('--root');
  if (arg('--data')) opts.dataDir = arg('--data');
  process.stdout.write(`${JSON.stringify(buildStackConfigs(opts), null, 2)}\n`);
}
