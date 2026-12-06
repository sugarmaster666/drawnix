import { describe, expect, it } from 'vitest';
import { countTextLines, flattenText, isSameTextContent, isStaleExternalText } from './text-sync';

/**
 * 中文输入「闪回」的判定逻辑测试。
 *
 * 背景：IME 上屏瞬间 DOM 已是新文字，但 plait 模型要晚 ~220ms 才跟上
 * （实测 17ms 时 model 落后、239ms 才一致）。
 * 那段时间外部传入的 `text` 是**旧快照**，若拿它覆盖编辑器内部内容，
 * 用户就会看到「整段文字消失、只剩刚上屏的那个字」。
 *
 * 浏览器里无法稳定复现这个时序（试过 CDP IME、16ms 采样都抓不到），
 * 所以把判定逻辑抽成纯函数单独测——这是能证明「不会再回退」的依据。
 */

/** 构造一个最简 slate 段落 */
const para = (text: string) => ({ children: [{ text }], type: 'paragraph' });
/** 带格式的段落，用于验证 flattenText 会拼出纯文本 */
const styledPara = (...parts: Array<{ text: string; bold?: boolean }>) => ({
  children: parts,
  type: 'paragraph',
});

describe('flattenText', () => {
  it('取单段纯文本', () => {
    expect(flattenText(para('中心主题'))).toBe('中心主题');
  });

  it('多段文本直接拼接', () => {
    expect(flattenText(styledPara({ text: 'AB' }, { text: '中', bold: true }))).toBe('AB中');
  });

  it('非对象输入返回空串', () => {
    expect(flattenText(null)).toBe('');
    expect(flattenText(undefined)).toBe('');
    expect(flattenText(42)).toBe('');
  });
});

describe('isSameTextContent', () => {
  it('同一引用算相同', () => {
    const node = para('AB');
    expect(isSameTextContent(node, node)).toBe(true);
  });

  it('文字相同但引用不同算相同（plait 每次重建 topic 对象）', () => {
    expect(isSameTextContent(para('AB'), para('AB'))).toBe(true);
  });

  it('文字不同算不同', () => {
    expect(isSameTextContent(para('AB'), para('ABC'))).toBe(false);
  });

  it('两边都是空串时不算相同（避免用空内容覆盖正在输入的内容）', () => {
    expect(isSameTextContent(para(''), para(''))).toBe(false);
  });
});

describe('isStaleExternalText', () => {
  /**
   * 这是本次修复的核心断言：
   * 内部是「AB中」、外部传回「AB」时，必须认定外部过旧并忽略，
   * 否则编辑器会被回退成 AB —— 也就是用户看到的闪回。
   */
  it('外部是内部的前缀（模型滞后）→ 判定为过旧', () => {
    expect(isStaleExternalText(para('AB'), para('AB中'))).toBe(true);
  });

  it('纯 ASCII 追加同样算过旧', () => {
    expect(isStaleExternalText(para('ABC'), para('ABCD'))).toBe(true);
  });

  it('外部更短但不是前缀 → 不是过旧（可能是真实的删除/撤销）', () => {
    expect(isStaleExternalText(para('XY'), para('AB中'))).toBe(false);
  });

  it('外部更长 → 不是过旧（正常的外部更新）', () => {
    expect(isStaleExternalText(para('ABCD'), para('AB'))).toBe(false);
  });

  it('长度相同但内容不同 → 不是过旧', () => {
    expect(isStaleExternalText(para('XY'), para('AB'))).toBe(false);
  });

  it('外部为空 → 不判定为过旧（交给其它分支处理，如清空画布）', () => {
    expect(isStaleExternalText(para(''), para('AB'))).toBe(false);
  });

  it('内部为空 → 不判定为过旧', () => {
    expect(isStaleExternalText(para('AB'), para(''))).toBe(false);
  });

  /**
   * IME 的典型序列：连续打「中」「华」。
   * 每次上屏后模型都短暂落后一格，两格都必须被识别为过旧。
   */
  it('连续 IME 上屏时，每一次落后都被识别', () => {
    expect(isStaleExternalText(para('AB'), para('AB中'))).toBe(true);
    expect(isStaleExternalText(para('AB中'), para('AB中华'))).toBe(true);
    // 追上之后就不该再判定为过旧
    expect(isStaleExternalText(para('AB中华'), para('AB中华'))).toBe(false);
  });
});

/**
 * `countTextLines` —— 行数聚类。
 *
 * 这组测试守的是「缩放画布后闪回复现」这个 bug：
 * `getClientRects()` 是屏幕坐标、`lineHeight` 是用户单位，
 * 不按缩放比换算阈值，缩小时两行会被误判成一行。
 */
describe('countTextLines', () => {
  /** 造一个 rect；top 是屏幕坐标 */
  const rect = (top: number, width = 100, height = 19) => ({ top, width, height });

  it('空输入返回 0', () => {
    expect(countTextLines([], 20, 1)).toBe(0);
  });

  it('单行被拆成多个 span（top 差 2px）算 1 行', () => {
    expect(countTextLines([rect(100), rect(102)], 20, 1)).toBe(1);
  });

  it('两行（top 差 20px）算 2 行', () => {
    expect(countTextLines([rect(100), rect(102), rect(120)], 20, 1)).toBe(2);
  });

  it('三行算 3 行', () => {
    expect(countTextLines([rect(100), rect(120), rect(140)], 20, 1)).toBe(3);
  });

  it('忽略零尺寸的 rect', () => {
    expect(countTextLines([rect(100, 0, 0), rect(120)], 20, 1)).toBe(1);
  });

  /**
   * 核心回归用例：缩放后行间距按比例缩小，必须仍能正确分行。
   *
   * 缩到 50%：两行在屏幕上的 top 差是 10px。
   * 若阈值仍用 lineHeight*0.5 = 10（用户单位），`10 < 10` 不成立但边界很脆，
   * 稍小一点的缩放就会判成同一行 → 低估成 1 行。
   * 按缩放换算后阈值是 20*0.5*0.5 = 5，10 > 5，稳定分成 2 行。
   */
  it('缩小到 50% 时，两行仍被识别为 2 行（不误判成 1 行）', () => {
    expect(countTextLines([rect(100), rect(110)], 20, 0.5)).toBe(2);
  });

  it('缩小到 40% 时，两行仍被识别为 2 行', () => {
    // 40% 时行间距只剩 8px，旧逻辑阈值 10 会误判成 1 行
    expect(countTextLines([rect(100), rect(108)], 20, 0.4)).toBe(2);
  });

  it('缩小到 30% 时，两行仍被识别为 2 行', () => {
    expect(countTextLines([rect(100), rect(106)], 20, 0.3)).toBe(2);
  });

  it('缩小到 25% 时，两行仍被识别为 2 行', () => {
    // 缩到 25%，行间距只剩 5px
    expect(countTextLines([rect(100), rect(105)], 20, 0.25)).toBe(2);
  });

  it('放大到 200% 时，同一行的微小差异仍算 1 行', () => {
    // 放大后同一行被拆段的 top 差也会放大到 4px，阈值是 20*2*0.5 = 20，仍算一行
    expect(countTextLines([rect(100), rect(104)], 20, 2)).toBe(1);
  });

  it('放大到 200% 时，两行（top 差 40px）算 2 行', () => {
    expect(countTextLines([rect(100), rect(140)], 20, 2)).toBe(2);
  });

  it('缩放比异常（0 或负数）按 1 处理，不崩', () => {
    expect(countTextLines([rect(100), rect(120)], 20, 0)).toBe(2);
    expect(countTextLines([rect(100), rect(120)], 20, -1)).toBe(2);
  });

  it('lineHeight 异常时退回默认 20，不崩', () => {
    expect(countTextLines([rect(100), rect(120)], 0, 1)).toBe(2);
  });

  it('阈值有 2px 下限：极小缩放也不会把同一行的差异当成两行', () => {
    // scale 极小，lineHeight*scale*0.5 会趋近 0，靠下限 2px 兜住
    expect(countTextLines([rect(100), rect(101)], 20, 0.01)).toBe(1);
  });
});
