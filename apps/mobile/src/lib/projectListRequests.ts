import { createRequestId, type ServerMessage } from '../types/protocol';

type ProjectReply = Extract<ServerMessage, { type: 'projects' }>;
export interface ProjectList {
  projectListState: 'idle' | 'loading' | 'ready' | 'error';
  projectStatus: string;
  desktopProjects: ProjectReply['projects'];
}

export const initialProjectList: ProjectList = { projectListState: 'idle', projectStatus: '', desktopProjects: [] };
type Update = Pick<ProjectList, 'projectListState' | 'projectStatus'> & Partial<Pick<ProjectList, 'desktopProjects'>>;
const timeoutMs = 20_000;
const timeoutText = '读取电脑项目超时，请重试。';

// Only one read can be in flight. Cached labels are for display, never proof of a fresh selection.
export class ProjectListRequests {
  private pending?: { id: string; timer: ReturnType<typeof setTimeout>; deadline: number };
  constructor(private readonly update: (value: Update) => void) {}

  refresh(send: (message: { type: 'projects.list'; requestId: string }) => boolean) {
    if (this.pending && Date.now() < this.pending.deadline) return;
    this.cancel();
    const id = createRequestId('projects');
    this.pending = {
      id, deadline: Date.now() + timeoutMs,
      timer: setTimeout(() => this.fail(id, timeoutText), timeoutMs),
    };
    this.update({ projectListState: 'loading', projectStatus: '正在读取电脑项目…' });
    try {
      if (send({ type: 'projects.list', requestId: id })) return;
    } catch { /* A socket may close between the ready check and send. */ }
    this.fail(id, '电脑未连接，请重连后重试。');
  }

  receive(message: ProjectReply) {
    if (!this.pending || message.requestId !== this.pending.id) return;
    // Phone backgrounding may defer timers past the nominal deadline.
    if (Date.now() >= this.pending.deadline) return this.fail(this.pending.id, timeoutText);
    const projects = message.projects;
    if (!Array.isArray(projects) || !projects.every(row => row && typeof row.path === 'string' && typeof row.name === 'string')) {
      return this.fail(this.pending.id, '电脑返回的项目清单无效，请重试。');
    }
    this.cancel();
    this.update({ projectListState: 'ready', desktopProjects: projects, projectStatus: projects.length ? '' : '电脑还没有已添加的项目。' });
  }

  fail(id: string, reason: string) {
    if (!this.pending || id !== this.pending.id) return;
    this.cancel();
    this.update({ projectListState: 'error', projectStatus: reason || '未能读取电脑项目，请重试。' });
  }

  reset(clearCache = false) {
    this.cancel();
    this.update(clearCache ? initialProjectList : { projectListState: 'idle', projectStatus: '' });
  }

  cancel() {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = undefined;
  }
}
