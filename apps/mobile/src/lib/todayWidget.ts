import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { completedSets, nextTrainingPart, trainingDateKey, trainingPartLabel, type SavedWorkout, type Workout } from './training';

export const todayWidget = registerPlugin<{
  addListener(event: 'entryAvailable', listener: () => void): Promise<PluginListenerHandle>;
  consumeEntry(): Promise<{ url?: string }>;
  refresh(): Promise<void>;
  updateTraining(options: { day: string; nextDay: string; today: string; next: string; later: string;
    active: boolean; activeTitle: string; trainingDetail: string }): Promise<void>;
}>('TodayWidget');
let lastTrainingSnapshot = '';

export function refreshTodayWidget() {
  if (Capacitor.getPlatform() === 'android') void todayWidget.refresh().catch(() => undefined);
}

export function publishWidgetTraining(history: SavedWorkout[], active: Workout | null, now = new Date()) {
  if (Capacitor.getPlatform() !== 'android') return;
  const dayAt = (offset: number) => trainingDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const plan = (day: string) => {
    const last = history.at(-1);
    if (last?.date === day) return `今天已练${trainingPartLabel[last.part]}`;
    const part = nextTrainingPart(history, day);
    return part === 'rest' ? '今天休息' : `今天练${trainingPartLabel[part]}`;
  };
  const day = dayAt(0);
  const nextDay = dayAt(1);
  const last = history.at(-1);
  const todaysSets = last?.date === day ? completedSets(last.exercises).length : 0;
  const activeTitle = active ? `继续练${trainingPartLabel[active.part]}` : '';
  const trainingDetail = active
    ? `已完成 ${completedSets(active.exercises).length}/${active.exercises.reduce((sum, row) => sum + row.sets.length, 0)} 组`
    : todaysSets ? `已完成 ${todaysSets} 组` : '';
  const snapshot = { day, nextDay, today: plan(day), next: plan(nextDay), later: plan(dayAt(2)),
    active: !!active, activeTitle, trainingDetail };
  const signature = JSON.stringify(snapshot);
  if (signature === lastTrainingSnapshot) return;
  lastTrainingSnapshot = signature;
  void todayWidget.updateTraining(snapshot).catch(() => {
    if (lastTrainingSnapshot === signature) lastTrainingSnapshot = '';
  });
}
