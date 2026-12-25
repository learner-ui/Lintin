import './discovery-page-styles';
import { useSearchParams } from 'react-router';
import { DiscoveryPageSurface, type DiscoveryKind } from '../../../../web/app/dashboard/trending/discovery-page-surface';
import { useDeviceDiscoveryList } from './use-device-discovery';

/** Trending Episodes / Podcasts / Latest over the device's public discovery snapshot. */
export function DeviceDiscoveryPage({ kind }: { kind: DiscoveryKind }) {
  const [search] = useSearchParams();
  return <DiscoveryPageSurface kind={kind} category={search.get('category')} useList={useDeviceDiscoveryList} />;
}
