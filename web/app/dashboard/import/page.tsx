"use client";
import { ImportFlowDialog } from "../../../components/ImportFlowDialog";
import { ImportPageSurface } from "./import-page-surface";
import { OpmlImportDialog } from "./opml-import-dialog";
import { useOpmlImport } from "./use-opml-import";

export default function ImportPage() {
  const batch = useOpmlImport();
  return <ImportPageSurface batch={{ hasDraft: batch.feeds.length > 0, error: batch.error,
    open: () => batch.setOpen(true), choose: batch.choose }}
    Flow={ImportFlowDialog}
    opmlDialog={batch.open ? <OpmlImportDialog batch={batch} /> : null} />;
}
