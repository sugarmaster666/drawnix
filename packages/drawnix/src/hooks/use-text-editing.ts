import { useSyncExternalStore } from 'react';
import { isTextEditing, subscribeTextEditing } from '../platform/text-editing';

const getServerSnapshot = () => false;

/** 是否正在编辑画布上的文本（进入编辑态会弹输入法） */
export const useTextEditing = (): boolean =>
  useSyncExternalStore(subscribeTextEditing, isTextEditing, getServerSnapshot);
