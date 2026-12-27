import { expect, it } from 'vitest';
import { noteForCopy } from '../src/components/JournalTools';
import { mailDraftId } from '../src/hooks/useMailDraft';
import { trainingCycle } from '../src/lib/trainingCycle';
import { planSchedule, type PersonalTodo } from '../src/lib/personalTodos';
import { todoWeek } from '../src/lib/todoCalendar';
import type { SavedWorkout, TrainingSet } from '../src/lib/training';

it('copies exactly the body including whitespace and falls back to the title only without body text', () => {
  const text = '  清单\n\n- 一\n- 二  \n';
  expect(noteForCopy({ title: '标题', text })).toBe(text);
  expect(noteForCopy({ title: '标题', text: ' \n\t' })).toBe('标题');
  expect(noteForCopy({ title: '', text: '' })).toBe('');
});

it('isolates reply drafts by pairing, mailbox, account and message even with reused message IDs', async () => {
  const keys = await Promise.all(['a,box,one,1', 'a,box,two,1', 'a,second,one,1',
    'b,box,one,1', 'a,box,one,2'].map(mailDraftId));
  expect(new Set(keys).size).toBe(5);
  expect(keys[0]).toMatch(/^[a-f0-9]{64}$/);
  expect(await mailDraftId('a,box,one,1')).toBe(keys[0]);
});

it('places one-off and repeating reminders on the right local days across a year boundary', () => {
  const task: PersonalTodo = { id: -1222222222, title: '读书', done: false, dailyTimes: ['10:00'], repeat: { kind: 'weekdays' } };
  const single = { id: -1111111111, done: false, title: '出发', remindAt: new Date(2027, 0, 3, 0, 0).getTime() };
  const days = todoWeek([task, single], '2026-12-31', 0);
  expect(days.map(d => d.date.getDate())).toEqual([28,29,30,31,1,2,3]);
  expect(days.map(d => d.entries.length)).toEqual([1,1,1,1,1,0,1]);
  expect(todoWeek([task, single], '2026-12-31', 1)[0]!.entries).toHaveLength(1);
});

it('schedules independent subtasks and rejects stale, repeated or completed selections as a unit', () => {
  const source = { title: '  备份  ', dates: [400, 200], steps: [{ title: '检查', done: false }] };
  const { todos } = planSchedule([], source, 100);
  expect(todos.map(t => t.remindAt)).toEqual([200, 400]);
  expect(new Set(todos.map(t => t.id)).size).toBe(2);
  expect(todos[0]!.subtasks![0]).not.toBe(todos[1]!.subtasks![0]);
  expect(() => planSchedule([], { ...source, dates: [400, 400] }, 100)).toThrow();
  const move = { selected: todos, time: 500 };
  expect(planSchedule(todos, move, 100).changed.map(t => t.remindAt)).toEqual([500, 500]);
  for (const patch of [{ title: '编辑中' }, { done: true }, { dailyTimes: ['10:00'] }, { remindAt: 301 }]) {
    expect(() => planSchedule([todos[0]!, { ...todos[1]!, ...patch }], move, 100)).toThrow('待办已变化');
  }
  expect(todos.map(t => t.remindAt)).toEqual([200, 400]);
});

it('compares completed work across adjacent cycles, excluding warmup, incomplete and future sets', () => {
  function session(date: string, weight: number, patch: Partial<TrainingSet> = {}, name = '划船'): SavedWorkout {
    const set = { id: date, weight, reps: 5, load: 'weight' as const, warmup: false, completedAt: 2, ...patch };
    return { id: date, date, revision: 1, part: 'back', startedAt: 1, endedAt: 2,
      exercises: [{ name, id: 'one', bodyweight: false, rest: 60, reps: 5, sets: [set] }] };
  }
  const history = [session('2026-11-01', 40), session('2026-12-01', 20), session('2026-12-15', 30),
    session('2026-12-20', 50), session('2026-12-23', 100, { warmup: true }),
    session('2026-12-24', 110, { completedAt: null }), session('2026-12-25', 200, { reps: 0 }), session('2026-12-29', 90)];
  const cycle = trainingCycle([...history].reverse(), '2026-12-28', 2);
  expect(cycle.start).toBe('2026-12-15');
  expect(cycle.prior).toEqual({ sessions: 1, sets: 1, records: 0, volume: 100 });
  expect(cycle.current).toEqual({ sessions: 2, sets: 2, records: 1, volume: 400 });
  const assist = { load: 'assistance' as const };
  const variants = trainingCycle([...history, session('2026-12-22', 25, assist),
    session('2026-12-26', 15, assist), session('2026-12-27', 75, {}, '另一动作')], '2026-12-28', 2);
  expect(variants.movements).toHaveLength(3);
  expect(variants.current.records).toBe(2);
  expect(variants.current.volume).toBe(775);
});
