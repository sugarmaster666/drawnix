import { useSyncExternalStore } from 'react';
import {
  getKeyboardInset,
  getKeyboardOverlap,
  subscribeKeyboardInset,
} from '../platform/keyboard-inset';

const getServerSnapshot = () => 0;

/** 键盘高度（CSS px），未弹出为 0 */
export const useKeyboardInset = (): number =>
  useSyncExternalStore(subscribeKeyboardInset, getKeyboardInset, getServerSnapshot);

/**
 * 键盘真正盖住画布的高度。
 * 布局已经自己让开键盘（adjustResize）时为 0，此时不需要额外偏移。
 */
export const useKeyboardOverlap = (): number =>
  useSyncExternalStore(subscribeKeyboardInset, getKeyboardOverlap, getServerSnapshot);
