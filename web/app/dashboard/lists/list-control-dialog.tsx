"use client";

import { ShellLink as Link } from "../../../components/ShellPlatform";
import { LibraryControlSurface } from "../../../components/LibraryControlSurface";
import { AppIcon } from "../../../components/AppIcon";
import { useLanguage } from "../../../components/LanguageProvider";
import { ListIcon } from "./list-icon";
import type { ListKind } from "./list-editor";
import { listDetailHref } from "../../../lib/list-kind";
import styles from "./list-control-dialog.module.css";

type Props = {
  list: { id: number; name: string; icon?: string; episode_count: number; podcast_count?: number; clip_count?: number };
  kind: ListKind;
  onClose: () => void;
  onEdit: () => void;
  onShare: () => Promise<void>;
  onDelete: () => Promise<void>;
};

export function ListControlDialog(props: Props) {
  const { text } = useLanguage();
  return <LibraryControlSurface title={text("列表操作", "List Control Dialog")} description={text("列表操作", "List Control Dialog")} drawerBelow={640} desktopClassName={`library-list-control-dialog ${styles.dialog}`} drawerClassName={`library-list-control-dialog ${styles.sheet}`} onClose={props.onClose}>
    {close => <ListControlPanel {...props} close={close} />}
  </LibraryControlSurface>;
}

function ListControlPanel({ list, kind, onClose, onEdit, onShare, onDelete, close }: Props & { close: () => void }) {
  const { text } = useLanguage();
  const count = kind === "clips" ? list.clip_count || 0 : kind === "podcasts" ? list.podcast_count || 0 : list.episode_count;
  const unit = kind === "clips" ? text("个片段", "clips") : kind === "podcasts" ? text("个播客", "podcasts") : text("集节目", "episodes");
  return <div className={styles.panel}>
      <Link href={listDetailHref(list.id, kind)} className={styles.identity} onClick={onClose}><ListIcon name={list.icon} /><span><strong>{list.name}</strong><small>{count} {unit}</small></span></Link>
      <div className={styles.actions}>
        <div className={styles.group}><button type="button" onClick={onEdit}><AppIcon name="square-pen" size={16} />{text("编辑", "Edit")}</button><button type="button" onClick={() => void onShare()}><AppIcon name="share-up" size={16} />{text("分享", "Share")}</button></div>
        <button type="button" className={styles.danger} onClick={() => void onDelete()}><AppIcon name="trash" size={16} />{text("删除", "Delete")}</button>
        <button type="button" className={styles.close} onClick={close}>{text("关闭", "Close")}</button>
      </div>
    </div>;
}
