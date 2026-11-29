/**
 * 真实交互验证：画一个图形 -> 通过菜单导出 PNG -> 断言文件真的落盘。
 *
 * 这一条覆盖了从 UI 到 utils/image 到 platform/download 到 Electron IPC 的完整链路，
 * 是手工点一遍「导出」的自动化等价物。
 */
const { _electron: electron } = require('playwright-core');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const desktopDir = path.resolve(__dirname, '..', 'apps', 'desktop');
const electronBinary = path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron.exe');

const log = (ok, label, extra = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) process.exitCode = 1;
};

(async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.NODE_ENV = 'production';

  const app = await electron.launch({
    executablePath: electronBinary,
    args: [desktopDir],
    cwd: desktopDir,
    env,
  });

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drawnix-export-'));

  try {
    const page = await app.firstWindow();
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });

    // 应用会持久化上次的工具状态（localforage -> localStorage），
    // 上一次测试可能停在绘制模式，导致这里的拖拽行为不可预期。
    // 先清空存储并重载，保证从干净的默认状态开始。
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.waitForSelector('.board-host-svg', { timeout: 20000 });
    await page.waitForTimeout(600);

    // 拦截系统保存对话框：直接返回临时目录里的固定路径
    await app.evaluate(
      ({ dialog }, targetPath) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: targetPath });
      },
      path.join(outDir, 'export.png')
    );

    // 用 viewport-container 的尺寸算中心：board-host-svg 是无限画布，
    // 其 boundingBox 可能超出视口（x/y 为负），不能用来定位鼠标
    const vpBox = await page.locator('.viewport-container').boundingBox();
    if (!vpBox) {
      throw new Error('找不到画布视口');
    }

    // 用矩形工具画一个图形，确保导出内容非空。
    // 默认 pointer 是 hand（抓手模式），鼠标拖拽只会平移画布，必须先切到形状工具。
    const cx = Math.round(vpBox.x + vpBox.width / 2);
    const cy = Math.round(vpBox.y + vpBox.height / 2);

    await page.getByRole('button', { name: '形状' }).click();
    await page.waitForTimeout(400);

    const pointerAfterShape = await page.evaluate(
      () => document.querySelector('.plait-board-container')?.className ?? ''
    );
    log(
      !pointerAfterShape.includes('pointer-hand'),
      '已切换到绘制模式',
      pointerAfterShape.split(' ').pop()
    );

    await page.mouse.move(cx - 120, cy - 80);
    await page.mouse.down();
    await page.mouse.move(cx + 120, cy + 80, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(600);

    const elementCount = await page.evaluate(() => {
      const host = document.querySelector('.element-host');
      return host ? host.childElementCount : 0;
    });
    log(elementCount > 0, '画布上已绘制图形', `${elementCount} 个元素`);

    // 走真实菜单：汉堡菜单 -> 导出图片 -> PNG
    await page.click('.app-toolbar button, .app-toolbar .tool-icon');
    await page.waitForTimeout(300);
    await page.getByText('导出图片', { exact: false }).first().click();
    await page.waitForTimeout(300);
    await page.getByText('PNG', { exact: false }).first().click();
    await page.waitForTimeout(2000);

    const exists = fs.existsSync(path.join(outDir, 'export.png'));
    let size = 0;
    let isPng = false;
    if (exists) {
      const buf = fs.readFileSync(path.join(outDir, 'export.png'));
      size = buf.length;
      // PNG magic number
      isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    }
    log(exists, '导出文件已落盘');
    log(size > 1000, '导出文件大小合理', `${size} 字节`);
    log(isPng, '导出文件是合法 PNG');
  } finally {
    await app.close();
    fs.rmSync(outDir, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error('导出测试异常：', error);
  process.exit(1);
});
