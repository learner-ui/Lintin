"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { useRef, type ReactElement } from "react";
import { AppIcon, type AppIconName } from "./AppIcon";
import styles from "./clip-action-menu.module.css";

export type ClipMenuItem = { label: string; icon: AppIconName; action?: () => void; href?: string; separator?: boolean; danger?: boolean; disabled?: boolean };

export function ClipActionMenu({ trigger, label, items, align = "start", alignOffset = 0, sideOffset = 4 }: { trigger: ReactElement; label: string; items: ClipMenuItem[]; align?: "start" | "center" | "end"; alignOffset?: number; sideOffset?: number }) {
  const selected = useRef<(() => void) | null>(null);
  return <Menu.Root><Menu.Trigger asChild>{trigger}</Menu.Trigger><Menu.Portal>
    <Menu.Content className={styles.menu} aria-label={label} align={align} alignOffset={alignOffset} sideOffset={sideOffset} collisionPadding={0} loop onCloseAutoFocus={() => {
      // Open the next modal only after this menu releases its focus trap and scroll lock.
      const action = selected.current; selected.current = null;
      if (action) requestAnimationFrame(action);
    }}>
      {items.map(item => <div key={item.label} role="presentation">
        {item.separator ? <Menu.Separator className={styles.separator} /> : null}
        <Menu.Item className={styles.item} disabled={item.disabled} data-danger={item.danger || undefined} asChild={!!item.href} onSelect={() => { selected.current = item.action || null; }}>
          {item.href ? <a href={item.href} download><AppIcon name={item.icon} size={16} />{item.label}</a> : <><AppIcon name={item.icon} size={16} />{item.label}</>}
        </Menu.Item>
      </div>)}
    </Menu.Content>
  </Menu.Portal></Menu.Root>;
}
