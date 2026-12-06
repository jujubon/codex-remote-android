import type { HomePage } from '../components/HomeNav';
import type { ComputerSection } from '../components/ComputerScreen';

export type WorkbenchRoute = {
  page: HomePage;
  computerSection?: ComputerSection;
  mail?: { id?: string; from: 'workbench' | 'todos' };
  todoId?: number;
};

export function selectHomePage(route: WorkbenchRoute, page: HomePage): WorkbenchRoute {
  return {
    page,
    mail: page === 'mail' ? route.mail : undefined,
    todoId: page === 'todos' || page === 'mail' ? route.todoId : undefined,
  };
}

export function openWorkbenchMail(route: WorkbenchRoute, mail: NonNullable<WorkbenchRoute['mail']>): WorkbenchRoute {
  return { page: 'mail', mail, todoId: mail.from === 'todos' ? route.todoId : undefined };
}

export function workbenchMailBackPage(route: Pick<WorkbenchRoute, 'mail'>): 'todos' | 'workbench' {
  return route.mail?.from ?? 'workbench';
}
