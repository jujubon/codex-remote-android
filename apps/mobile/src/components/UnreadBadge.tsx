export function UnreadBadge({ count = 0, id }: { count?: number; id?: string }) {
  if (!(count > 0)) return null;
  return <span className="unread-badge" id={id} role="img" aria-label={count + ' 条未读'}>
    {count > 99 ? '99+' : count}
  </span>;
}
