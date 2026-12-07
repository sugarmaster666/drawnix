(() => {
  // 1. 菜单里是否有新建按钮（先打开菜单）
  const menuBtn = document.querySelector('.app-toolbar button, [aria-label*="菜单"], [aria-label*="menu"]');
  const result = {
    menuBtnFound: !!menuBtn,
    menuBtnLabel: menuBtn?.getAttribute('aria-label') || menuBtn?.textContent?.slice(0,10),
    hasNewBtn: !!document.querySelector('[data-testid="new-board-button"]'),
    hasResetBtn: !!document.querySelector('[data-testid="reset-button"]'),
    boardCount: (window.__PLAIT_BOARD_FOR_TEST__?.children || []).length
  };
  return result;
})()
