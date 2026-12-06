/**
 * 通过 adb 转发的 WebView DevTools socket 直接执行 JS / 读日志。
 *
 * 为什么不用 DevTools 界面：桌面 Chrome 打开 inspect 时是白屏
 * （版本/前端资源加载问题），但底层的 CDP WebSocket 是通的，
 * 直接用协议通信反而更稳、也更容易自动化。
 *
 * 用法：
 *   node scripts/android-webview-cdp.js eval "<js 表达式>"
 *   node scripts/android-webview-cdp.js log             # 读 IME 追踪日志
 */
const WebSocket = require('../tmp-cdp/node_modules/ws');

const PORT = process.env.DRAWNIX_CDP_PORT || '9333';

const fetchTargets = async () => {
  const res = await fetch(`http://127.0.0.1:${PORT}/json`);
  return res.json();
};

const connect = (wsUrl) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });

/** 发一条 CDP 命令并等它的结果 */
const send = (ws, id, method, params) =>
  new Promise((resolve, reject) => {
    const onMessage = (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.id !== id) {
        return;
      }
      ws.off('message', onMessage);
      if (msg.error) {
        reject(new Error(msg.error.message));
        return;
      }
      resolve(msg.result);
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });

const main = async () => {
  const mode = process.argv[2] || 'eval';
  let expression = process.argv[3] || '1';

  // 支持从文件读表达式：PowerShell 传带引号的 JS 会被吃掉转义，
  // 用 `--file path` 最省事。
  if (mode === '--file' || process.argv[2] === '--file') {
    expression = require('node:fs').readFileSync(process.argv[3], 'utf8');
  }

  const targets = await fetchTargets();
  const page = targets.find((t) => t.type === 'page' && t.url.includes('localhost'));
  if (!page) {
    console.error('找不到 Drawnix 的 WebView 页面，确认 App 在前台');
    process.exit(1);
  }

  const ws = await connect(page.webSocketDebuggerUrl);
  try {
    await send(ws, 1, 'Runtime.enable', {});
    const result = await send(ws, 2, 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      console.error('执行出错:', JSON.stringify(result.exceptionDetails, null, 2));
      process.exitCode = 1;
    } else {
      const value = result.result?.value;
      console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    }
  } finally {
    ws.close();
  }
};

main().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
