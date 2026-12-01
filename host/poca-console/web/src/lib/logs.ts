// 日志面板的数据整形：相邻且完全相同的行折叠成一条。
// 组件刷屏（例如会话拆除时每个失败收包一行）会把有效日志挤出 tail，折叠后仍保留次数。
import type { LogEntry } from "./types";

export interface LogGroup {
  entry: LogEntry;
  count: number;
}

/**
 * 把相邻、level 与 text 都相同的日志合并成一条；时间戳与级别取该组里最新的一次。
 * 只合并连续行：同一句话在中间隔了别的行之后再次出现，会重新起一条。
 */
export function groupRepeatingLogs(entries: LogEntry[]): LogGroup[] {
  const groups: LogGroup[] = [];
  for (const entry of entries) {
    const tail = groups[groups.length - 1];
    if (tail && tail.entry.level === entry.level && tail.entry.text === entry.text) {
      tail.entry = entry;
      tail.count += 1;
      continue;
    }
    groups.push({ entry, count: 1 });
  }
  return groups;
}
