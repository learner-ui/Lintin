"use client";

import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { useHomeCustomizeDialog } from "./use-home-customize-dialog";
import { useBackdropDismiss } from "../../../components/use-backdrop-dismiss";
import { AppIcon, type AppIconName } from "../../../components/AppIcon";

export type HomeSectionId = "collections" | "podcasts" | "updates" | "for-you" | "popular-episodes" | "popular-podcasts" | "latest";

export type HomeSectionPreference = {
  id: HomeSectionId;
  visible: boolean;
};

export type HomeSectionLabel = {
  title: string;
  description: string;
  icon: AppIconName;
};

type HomeCustomizeDrawerProps = {
  sections: HomeSectionPreference[];
  setSections: Dispatch<SetStateAction<HomeSectionPreference[]>>;
  labels: Record<HomeSectionId, HomeSectionLabel>;
  title: string;
  description: string;
  saveLabel: string;
  cancelLabel: string;
  closeLabel: string;
  hideLabel: (title: string) => string;
  showLabel: (title: string) => string;
  moveLabel: (title: string) => string;
  onSave: () => void;
  onCancel: () => void;
};

function SortableSectionRow({
  section,
  label,
  hideLabel,
  showLabel,
  moveLabel,
  onToggle,
}: {
  section: HomeSectionPreference;
  label: HomeSectionLabel;
  hideLabel: string;
  showLabel: string;
  moveLabel: string;
  onToggle: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: section.id, transition: null });

  return <div
    ref={setNodeRef}
    className={`podwise-home-customize-row${section.visible ? "" : " is-hidden"}${isDragging ? " is-dragging" : ""}`}
    data-customize-section={section.id}
    style={{ transform: CSS.Transform.toString(transform), transition }}
  >
    <button
      className="podwise-home-drag-handle"
      type="button"
      aria-label={moveLabel}
      {...attributes}
      {...listeners}
    >
      <AppIcon name="grip" size={16} />
      <span><span><AppIcon name={label.icon} size={16} />{label.title}</span><small>{label.description}</small></span>
    </button>
    <span className="podwise-home-customize-separator" aria-hidden="true" />
    <button className="podwise-home-visibility-toggle" type="button" aria-label={section.visible ? hideLabel : showLabel} aria-pressed={section.visible} onClick={onToggle}>
      <AppIcon name={section.visible ? "eye" : "eye-off"} size={20} />
    </button>
  </div>;
}

export function HomeCustomizeDrawer({
  sections,
  setSections,
  labels,
  title,
  description,
  saveLabel,
  cancelLabel,
  closeLabel,
  hideLabel,
  showLabel,
  moveLabel,
  onSave,
  onCancel,
}: HomeCustomizeDrawerProps) {
  const [activeId, setActiveId] = useState<HomeSectionId | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const { closing, close } = useHomeCustomizeDialog(dialogRef, activeId, onCancel);
  const backdrop = useBackdropDismiss(() => close(onCancel), !closing && !activeId);
  const sensors = useSensors(
    useSensor(MouseSensor),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function moveActiveSection(event: DragEndEvent) {
    const overId = event.over?.id as HomeSectionId | undefined;
    const draggedId = event.active.id as HomeSectionId;
    if (!overId || overId === draggedId) return;
    setSections((current) => {
      const from = current.findIndex((section) => section.id === draggedId);
      const to = current.findIndex((section) => section.id === overId);
      return from < 0 || to < 0 ? current : arrayMove(current, from, to);
    });
  }

  function finishDrag(event: DragEndEvent) {
    moveActiveSection(event);
    setActiveId(null);
  }

  return createPortal(<div className={`podwise-home-customize-layer${closing ? " is-closing" : ""}`} role="presentation" {...backdrop}>
    <aside ref={dialogRef} className="podwise-home-customize-drawer" inert={closing} aria-hidden={closing} role="dialog" aria-modal="true" aria-labelledby="home-customize-title" aria-describedby="home-customize-description">
      <header>
        <h2 id="home-customize-title">{title}</h2>
        <p id="home-customize-description">{description}</p>
      </header>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragStart={(event: DragStartEvent) => setActiveId(event.active.id as HomeSectionId)}
        onDragEnd={finishDrag}
        onDragCancel={() => setActiveId(null)}
      >
        <SortableContext items={sections.map((section) => section.id)} strategy={verticalListSortingStrategy}>
          <div className="podwise-home-customize-list">
            {sections.map((section) => <SortableSectionRow
              key={section.id}
              section={section}
              label={labels[section.id]}
              hideLabel={hideLabel(labels[section.id].title)}
              showLabel={showLabel(labels[section.id].title)}
              moveLabel={moveLabel(labels[section.id].title)}
              onToggle={() => setSections((current) => current.map((item) => item.id === section.id ? { ...item, visible: !item.visible } : item))}
            />)}
          </div>
        </SortableContext>
      </DndContext>
      <footer>
        <button className="podwise-home-customize-save" type="button" disabled={closing} onClick={() => close(onSave)}>{saveLabel}</button>
        <button type="button" disabled={closing} onClick={() => close(onCancel)}>{cancelLabel}</button>
      </footer>
      <button className="podwise-home-customize-close" type="button" aria-label={closeLabel} disabled={closing} onClick={() => close(onCancel)}><AppIcon name="x" size={16} /></button>
    </aside>
  </div>, document.body);
}
