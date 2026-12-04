import { describe, expect, it } from 'vitest';
import { flattenText, isSameTextContent, isStaleExternalText } from './text-sync';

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
