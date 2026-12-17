export function heartbeatTrigger(content: string) {
  return /^\s*<heartbeat>\s*<automation_id>[^<>]+<\/automation_id>\s*<current_time_iso>[^<>]+<\/current_time_iso>\s*<instructions>[\s\S]*?<\/instructions>\s*<\/heartbeat>\s*$/.test(content);
}

// Only unwrap a whole automation result, never an example inside prose or code.
export function heartbeatSummary(content: string, streaming = false) {
  const start = /^\s*<heartbeat>\s*<automation_id>[^<>]+<\/automation_id>\s*<decision>(DONT_NOTIFY|NOTIFY)<\/decision>\s*<message>\s*/.exec(content);
  if (!start) {
    if (streaming && /^\s*<heartbeat>\s*(?:<automation_id>|$)/.test(content)) return { notify: false, text: '' };
    return;
  }
  const rest = content.slice(start[0].length);
  const end = /<\/message>\s*<\/heartbeat>\s*$/.exec(rest);
  if (!end && !streaming) return;
  const text = end ? rest.slice(0, end.index) : rest.replace(/<\/message>[\s\S]*$/, '');
  if (text.includes('</heartbeat>')) return;
  return { notify: start[1] === 'NOTIFY', text: text.trim() };
}
