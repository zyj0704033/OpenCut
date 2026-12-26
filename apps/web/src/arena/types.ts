import type { Draft } from '@opencut/core';
import type { AgentKind, EditChoice, RunMetrics, VersionInfo } from '../../../../packages/cli/src/arena/protocol.ts';

/** 选手。记录成绩时整份存下快照，之后改名或删除不影响历史 */
export interface Contender { id: string; /** 用户起的名字；空则由各项拼出 */ name: string; agent: AgentKind; model: string; /** 'current' 或提交号 */ version: string; edit: EditChoice }
/** 成绩里的选手快照。version 保持原样（'current' 重跑时仍用当前代码），commit 与 changes 为当时实际的代码 */
export interface ContenderSnapshot extends Contender { commit: string; changes: string; versionLabel: string }

export type CaseGroup = 'basic' | 'caption' | 'speech' | 'rhythm' | 'package' | 'creative';
export const CASE_GROUPS: Record<CaseGroup, string> = { basic: '基础修改', caption: '字幕', speech: '口播粗剪', rhythm: '节奏卡点', package: '包装', creative: '自由发挥' };
export interface ArenaCase {
  /** 内置题固定不变，如 'chain'；自建题以 case_ 开头，同时是起始草稿的编号 */
  id: string;
  title: string;
  group: CaseGroup;
  prompt: string;
  /** 看点：人评选时该注意什么，每条一句 */
  focus: string[];
  builtin: boolean;
  /** 能由程序核对对错 */
  checkable: boolean;
  createdAtMs: number;
}
/** 内置题的实现，由 cases/ 提供 */
export interface BuiltinCase extends ArenaCase {
  builtin: true;
  /** 生成起始草稿并返回（不保存）。素材在这里存入素材库 */
  prepare(id: string, name: string): Promise<Draft>;
  /** 返回问题列表，空为通过 */
  check?(before: Draft, after: Draft): string[];
}

export type TrialState = 'waiting' | 'running' | 'done' | 'failed' | 'interrupted';
/** 一次成绩 */
export interface Trial {
  /** 同时是结果草稿的编号，trial_ 开头 */
  id: string;
  roundId: string;
  /** 做题当时的题目快照 */
  case: Pick<ArenaCase, 'id' | 'title' | 'group' | 'prompt' | 'focus' | 'builtin' | 'checkable'>;
  contender: ContenderSnapshot;
  /** 同一选手同一题的第几次，从 1 开始 */
  attempt: number;
  mode: 'auto' | 'manual';
  state: TrialState;
  error: string | null;
  createdAtMs: number;
  metrics: RunMetrics | null;
  /** 起始草稿的编号（trial_ 开头，一轮里同题共用），用来回看原片和重新核对 */
  sourceDraftId: string;
  /** null 为不能核对或还没有核对 */
  problems: string[] | null;
  /** 最近的过程，供查看；最多 200 条 */
  log: { atMs: number; kind: 'call' | 'error' | 'say'; text: string }[];
}
/** 一次「开始」产生的一组成绩 */
export interface Round { id: string; createdAtMs: number; caseIds: string[]; contenderIds: string[]; /** 只有一位选手时，各题拿来对照的以前的成绩 */ rivals?: Record<string, string> }
/** 评选：winner 为更好的成绩编号，'tie' 差不多，'neither' 都不行 */
export interface Vote { id: string; caseId: string; trialIds: [string, string]; winner: string; blind: boolean; note: string; createdAtMs: number }

/** 版本的名字。主分支会一直往前走，用它称呼某个旧版本会误导 */
export const versionNick = (v: Pick<VersionInfo, 'names'>): string | undefined => v.names.find((n) => !/^(.+\/)?(main|master)$/.test(n));
export { isArenaDraft } from '../../../../packages/cli/src/arena/protocol.ts';
