import {
  getSelectedElements,
  PlaitBoard,
  PlaitElement,
  Point,
  toHostPoint,
  toViewBoxPoint,
  Transforms,
} from '@plait/core';
import { buildClipboardData, insertClipboardData } from '@plait/common';
import { copyNewNode, createMindElement, findNewChildNodePath, MindElement } from '@plait/mind';

/**
 * 节点剪切/复制/粘贴（移动端补齐的能力）。
 *
 * 为什么需要自己实现：桌面上靠系统剪贴板 + 键盘快捷键，
 * 移动端没有 Ctrl+C/V，也没有稳定的原生剪贴板读取权限，
 * 所以剪贴板内容只放在内存里（进程内有效）。
 *
 * 为什么用 plait 的 `buildClipboardData` 而不是自己 clone：
 * 它会把元素坐标平移到以锚点为原点，粘贴时再挪回去；
 * 直接 JSON 深拷贝会出现「粘贴后跑到很远的地方」。
 *
 * 粘贴目标（用户需求）：
 *   选中某节点 → 成为该节点的子节点
 *   没有选中   → 粘在可视区中央
 */

export type NodeClipboardPayload = {
  elements: PlaitElement[];
  /** 复制时的锚点，粘贴时用它做相对定位 */
  startPoint: Point;
  operation: 'cut' | 'copy';
};

let payload: NodeClipboardPayload | null = null;
let listeners: Array<() => void> = [];

const notify = () => listeners.forEach((fn) => fn());

export const subscribeNodeClipboard = (listener: () => void) => {
  listeners.push(listener);
  return () => {
    listeners = listeners.filter((item) => item !== listener);
  };
};

export const getNodeClipboard = (): NodeClipboardPayload | null => payload;

/** 仅供测试复位 */
export const clearNodeClipboard = () => {
  payload = null;
  notify();
};

const getSelectionAnchor = (board: PlaitBoard, elements: PlaitElement[]): Point => {
  const rectangle = board.getRectangle(elements[0]);
  return rectangle ? [rectangle.x, rectangle.y] : [0, 0];
};

export const copySelectedElements = (board: PlaitBoard): boolean => {
  const elements = getSelectedElements(board);
  if (!elements.length) {
    return false;
  }
  const startPoint = getSelectionAnchor(board, elements);
  payload = {
    elements: buildClipboardData(board, elements, startPoint) as PlaitElement[],
    startPoint,
    operation: 'copy',
  };
  notify();
  return true;
};

export const cutSelectedElements = (board: PlaitBoard): boolean => {
  const elements = getSelectedElements(board);
  if (!elements.length) {
    return false;
  }
  const startPoint = getSelectionAnchor(board, elements);
  const snapshot = buildClipboardData(board, elements, startPoint) as PlaitElement[];
  // 先存再删：顺序反了会拿不到内容
  board.deleteFragment(elements);
  payload = { elements: snapshot, startPoint, operation: 'cut' };
  notify();
  return true;
};

/**
 * 深拷贝思维导图节点（含子树），并重新生成 id。
 *
 * ⚠️ 关键：**必须把 `type` 归一成 `mind_child`**。
 * 复制根节点时它的 type 是 `'mind'`，直接插到别人下面会让 plait 把它当成
 * 一个独立的根节点渲染（表现为新节点跑到根层级，而不是成为子节点）。
 *
 * `copyNewNode` 只处理一层，所以子节点要自己递归；不递归会丢层级。
 */
const cloneMindSubtree = (element: MindElement): MindElement => {
  const base = copyNewNode(element);
  const cloned = { ...base, type: 'mind_child' } as MindElement;
  if (!element.children?.length) {
    return cloned;
  }
  return {
    ...cloned,
    children: element.children.map((child) => {
      const type = (child as { type?: string }).type;
      return type === 'mind' || type === 'mind_child'
        ? cloneMindSubtree(child as MindElement)
        : child;
    }),
  } as MindElement;
};

/** 把内容粘贴成指定思维导图节点的子节点 */
const insertAsMindChildren = (board: PlaitBoard, parent: MindElement, elements: PlaitElement[]) => {
  const childPath = findNewChildNodePath(board, parent);
  if (!childPath) {
    return;
  }
  // ⚠️ 必须用 pathRef：每次 insertNode 之后同级下标都会变，
  // 直接复用固定路径会把后续元素插到别处。plait 内部的 insertNodes 也这么做。
  const pathRef = board.pathRef(childPath);

  elements.forEach((element) => {
    const type = (element as { type?: string }).type;
    // 只接受思维导图节点：把形状/文本塞进导图层级不会有好结果
    if (type !== 'mind_child' && type !== 'mind') {
      return;
    }
    if (!pathRef.current) {
      return;
    }
    // 用 plait 的 createMindElement 造节点，而不是直接塞 JSON。
    // 后者缺少 plait 期望的默认字段（width/height/layout 等），
    // 会被当成不完整的节点、渲染到错误位置。
    const cloned = cloneMindSubtree(element as MindElement);
    const newElement = createMindElement(
      cloned.data?.topic as unknown as Parameters<typeof createMindElement>[0],
      {
        fill: (cloned as { fill?: string }).fill,
        strokeColor: (cloned as { strokeColor?: string }).strokeColor,
        strokeWidth: (cloned as { strokeWidth?: number }).strokeWidth,
      }
    );
    Transforms.insertNode(board, newElement, pathRef.current);
  });

  pathRef.unref();
};

/** 可视区中心对应的画布坐标 */
const getViewportCenterPoint = (board: PlaitBoard): Point => {
  const container = PlaitBoard.getBoardContainer(board);
  const rect = container.getBoundingClientRect();
  const centerX = rect.x + rect.width / 2;
  const centerY = rect.y + rect.height / 2;
  return toViewBoxPoint(board, toHostPoint(board, centerX, centerY));
};

/**
 * 把剪贴板内容粘贴到画布。
 *
 * `explicitParent` 由调用方显式传入（节点快捷条里就是当前选中节点）。
 * 为什么不让它自己读选中态：点按过程中 plait 会把 selection 清空或重算，
 * 读到的往往是空，结果粘贴落到根层级而不是期望的父节点下。
 */
export const pasteElements = (board: PlaitBoard, explicitParent?: MindElement): boolean => {
  if (!payload || !payload.elements.length) {
    return false;
  }
  const parent = explicitParent ?? (getSelectedElements(board)[0] as MindElement | undefined);

  if (parent && MindElement.isMindElement(board, parent)) {
    insertAsMindChildren(board, parent, payload.elements);
    notify();
    return true;
  }

  insertClipboardData(board, payload.elements, getViewportCenterPoint(board));
  notify();
  return true;
};
