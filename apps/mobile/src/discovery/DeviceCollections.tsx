import './collections-styles';
import { EditorialCollectionsSurface } from '../../../../web/app/dashboard/collections/collections-surface';
import { useDeviceCollections } from './use-device-discovery';

export function DeviceCollections() {
  return <EditorialCollectionsSurface useCollections={useDeviceCollections} />;
}
