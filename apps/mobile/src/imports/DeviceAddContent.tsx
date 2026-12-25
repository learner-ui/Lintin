import { useLocation, useNavigate } from 'react-router';
import { AddContentPageFrame, AddContentWorkbenchSurface } from '../../../../web/components/AddContentWorkbenchSurface';
import { useShellPlatform } from '../../../../web/components/ShellPlatform';
import { DeviceFeedFlow } from './DeviceFeedImport';

/** The shared workbench on native import flows; `compact` is Home's embedded variant. */
export function DeviceAddContentWorkbench({ compact = false }: { compact?: boolean }) {
  const { Link } = useShellPlatform();
  const { search } = useLocation();
  const navigate = useNavigate();
  return <AddContentWorkbenchSurface key={search} page={!compact} compact={compact} Link={Link} navigation={{ push: navigate }}
    routeSearch={compact ? undefined : search} ImportFlowDialog={DeviceFeedFlow} />;
}

export function DeviceAddContent() {
  return <AddContentPageFrame><DeviceAddContentWorkbench /></AddContentPageFrame>;
}
