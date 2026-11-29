import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { TrainingRest } from './training';

const channelId = 'workout_rest_v1';
const notificationId = -18421;
let pending = Promise.resolve();

export function supportsTrainingNotifications() { return Capacitor.getPlatform() === 'android'; }

export async function trainingNotificationStatus() {
  if (!supportsTrainingNotifications()) return { display: false, exact: false };
  const [display, exact] = await Promise.all([
    LocalNotifications.checkPermissions(),
    LocalNotifications.checkExactNotificationSetting(),
  ]);
  return { display: display.display === 'granted', exact: exact.exact_alarm === 'granted' };
}

export async function requestTrainingNotifications() {
  const status = await trainingNotificationStatus();
  if (!status.display) await LocalNotifications.requestPermissions();
  else if (!status.exact) await LocalNotifications.changeExactNotificationSetting();
  return trainingNotificationStatus();
}

export function updateTrainingRestNotification(rest: TrainingRest | null): Promise<void> {
  if (!supportsTrainingNotifications()) return Promise.resolve();
  const next = pending.then(async () => {
    const ids = [{ id: notificationId }];
    await LocalNotifications.cancel({ notifications: ids });
    const delivered = await LocalNotifications.getDeliveredNotifications();
    const matching = delivered.notifications.filter(item => item.id === notificationId);
    if (matching.length) await LocalNotifications.removeDeliveredNotifications({ notifications: matching });
    if (!rest || rest.endsAt <= Date.now() || (await LocalNotifications.checkPermissions()).display !== 'granted') return;
    await LocalNotifications.createChannel({
      id: channelId, name: '训练组歇', description: '训练组歇倒计时结束提醒',
      importance: 4, vibration: true,
    });
    if (rest.endsAt <= Date.now()) return;
    await LocalNotifications.schedule({ notifications: [{
      id: notificationId, channelId, title: '组歇结束', body: '可以开始下一组了',
      schedule: { at: new Date(rest.endsAt), allowWhileIdle: true }, extra: { trainingRest: true },
    }] });
  });
  pending = next.catch(() => undefined);
  return next;
}
