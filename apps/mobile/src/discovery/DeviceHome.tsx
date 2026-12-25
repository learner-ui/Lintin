import './home-styles';
import { HomeSurface } from '../../../../web/app/dashboard/home/home-surface';
import { useLanguage } from '../../../../web/components/LanguageProvider';
import { DeviceAddContentWorkbench } from '../imports/DeviceAddContent';
import { useDeviceHome } from './use-device-discovery';

/** Web Home over the device library and its public discovery snapshot. */
export function DeviceHome() {
  const { text } = useLanguage();
  return <HomeSurface useHomeData={useDeviceHome} addContent={<DeviceAddContentWorkbench compact />}
    unavailableMessage={text('暂时无法读取云端内容，请重试。', 'Cloud content is unavailable. Try again.')} />;
}
