import React from 'react';
import { getMenuItemClassName, useHandleMenuItemClick } from './common';
import MenuItemContent from './menu-item-content';
import { openExternal } from '../../platform/download';

const MenuItemLink = ({
  icon,
  shortcut,
  href,
  children,
  onSelect,
  className = '',
  selected,
  ...rest
}: {
  href: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
  shortcut?: string;
  className?: string;
  selected?: boolean;
  onSelect?: (event: Event) => void;
} & React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
  const handleClick = useHandleMenuItemClick(rest.onClick, onSelect);

  const onClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
    // 先走菜单通用的关闭逻辑，再拦截默认导航。
    // 桌面壳里必须交给系统浏览器，否则会把整个应用窗口导航出去。
    handleClick(event);
    event.preventDefault();
    void openExternal(href);
  };

  return (
    <a
      {...rest}
      href={href}
      target="_blank"
      rel="noreferrer"
      className={getMenuItemClassName(className, selected)}
      title={rest.title ?? rest['aria-label']}
      onClick={onClick}
    >
      <MenuItemContent icon={icon} shortcut={shortcut}>
        {children}
      </MenuItemContent>
    </a>
  );
};

export default MenuItemLink;
MenuItemLink.displayName = 'MenuItemLink';
