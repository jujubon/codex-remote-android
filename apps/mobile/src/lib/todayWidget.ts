import { Capacitor, registerPlugin } from '@capacitor/core';
import { nextTrainingPart, trainingDateKey, trainingPartLabel, type SavedWorkout } from './training';

const widget = registerPlugin<{
  refresh(): Promise<void>;
  updateTraining(options: { day: string; nextDay: string; today: string; next: string; later: string; active: boolean }): Promise<void>;
}>('TodayWidget');

export function refreshTodayWidget() {
  if (Capacitor.getPlatform() === 'android') void widget.refresh().catch(() => undefined);
}

export function publishWidgetTraining(history: SavedWorkout[], active: boolean, now = new Date()) {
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
  void widget.updateTraining({ day, nextDay, today: plan(day), next: plan(nextDay), later: plan(dayAt(2)), active }).catch(() => undefined);
}
