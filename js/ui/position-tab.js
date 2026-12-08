// The robot position tab chosen on the drill list, per robot model. New
// drills start in it, and creating a drill in another position switches to it.
import { store } from '../store.js';
import { deviceOf } from '../core/devices.js';

export function selectedPosition(device) {
  const dev = deviceOf(device);
  const p = Number(store.settings.positionTab?.[dev.id]);
  return dev.positions.includes(p) ? p : dev.defaultPosition;
}

export function setSelectedPosition(device, position) {
  const id = deviceOf(device).id;
  store.settings.positionTab = { ...store.settings.positionTab, [id]: position };
  store.saveSettings();
}
