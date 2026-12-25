import { useEffect, useRef, useState } from 'react';
import { ImportPageSurface, type ImportFlowProps } from '../../../../web/app/dashboard/import/import-page-surface';
import { ImportFlowSurface } from '../../../../web/components/ImportFlowSurface';
import { useShellPlatform } from '../../../../web/components/ShellPlatform';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { importDeviceFeed } from '../library/native-library';
import { createFeedImportSession, emptyFeedImport } from './feed-import-session';
import { OpmlImportDialog } from '../../../../web/app/dashboard/import/opml-import-dialog';
import { useOpmlImportBatch } from '../../../../web/app/dashboard/import/use-opml-import-batch';
import { deviceOpmlImport } from './device-opml-import';

export function DeviceFeedFlow({ url, limit, onClose, onError }: ImportFlowProps) {
  const { Link } = useShellPlatform();
  const { text } = useLanguage();
  const [state, setState] = useState(emptyFeedImport);
  const session = useRef<ReturnType<typeof createFeedImportSession> | null>(null);
  useEffect(() => {
    const current = createFeedImportSession(url, limit, importDeviceFeed, setState);
    session.current = current;
    return () => { current.dispose(); session.current = null; };
  }, [url, limit]);
  return <ImportFlowSurface url={url} Link={Link} onClose={onClose} onError={onError}
    publicLabel={text('公开：所有成员可见，已处理结果可共享', 'Public: Visible to signed-in members; processed results are shared')}
    resultHref="/dashboard/episodes?view=imports" resultLabel={text('查看导入', 'View Imports')}
    controller={{ ...state, setStep: step => session.current?.setStep(step),
      launch: async visibility => { await session.current?.launch(visibility); }, retry: () => session.current?.retry() }} />;
}

/** Web `dashboard/import/page.tsx` on the device: same page, OPML batch and dialog. iOS's document picker does not know
 * the `.opml` type, so every file is offered and the content is validated as on Web. */
export function DeviceFeedImport() {
  const batch = useOpmlImportBatch(deviceOpmlImport);
  return <ImportPageSurface fileAccept="" batch={{ hasDraft: batch.feeds.length > 0, error: batch.error,
    open: () => batch.setOpen(true), choose: batch.choose }}
    Flow={DeviceFeedFlow} opmlDialog={batch.open ? <OpmlImportDialog batch={batch} /> : null} />;
}
