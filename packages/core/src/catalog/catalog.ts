import type { Resource, ResourceKind, ResourceOf } from './types.ts';

export interface ResourceQuery {
  kind?: ResourceKind | ResourceKind[];
  category?: string;
  text?: string;
  limit?: number;
  /** 额外筛选，如动画的 slot/target */
  where?: (r: Resource) => boolean;
}

const normalize = (s: string) => s.toLowerCase().trim();

function relevance(resource: Resource, terms: string[]): number {
  const name = normalize(resource.name), id = normalize(resource.id), category = normalize(resource.category);
  const tags = resource.tags.map(normalize), description = normalize(resource.description);
  let total = 0;
  for (const term of terms) {
    let score = 0;
    if (name === term || id === term) score = 100;
    else if (tags.includes(term)) score = 60;
    else if (name.includes(term)) score = 50;
    else if (tags.some((t) => t.includes(term) || (t.length > 1 && term.includes(t)))) score = 30;
    else if (category.includes(term) || id.includes(term)) score = 20;
    else if (description.includes(term)) score = 15;
    else if (/[\u4e00-\u9fff]/.test(term) && term.length > 1) {
      // 中文不分词：按二元组命中比例给分，「复古胶片感」能找到「胶片」
      const haystack = [name, category, description, ...tags].join(' ');
      let hits = 0;
      for (let i = 0; i < term.length - 1; i++) if (haystack.includes(term.slice(i, i + 2))) hits++;
      score = (hits / (term.length - 1)) * 12;
    }
    total += score;
  }
  return total;
}

/** 资源目录：元数据的登记与检索。资源的具体实现（着色器、绘制函数、音频）由各引擎按 ID 登记。 */
export class ResourceCatalog {
  private readonly items = new Map<string, Resource>();

  constructor(resources: readonly Resource[] = []) { this.register(resources); }

  register(resources: readonly Resource[]): void {
    for (const r of resources) {
      if (this.items.has(r.id)) throw new Error(`资源 ID 重复: ${r.id}`);
      this.items.set(r.id, r);
    }
  }
  get(id: string): Resource | undefined { return this.items.get(id); }
  getOf<K extends ResourceKind>(kind: K, id: string): ResourceOf<K> | undefined {
    const r = this.items.get(id);
    return r?.kind === kind ? (r as ResourceOf<K>) : undefined;
  }
  list<K extends ResourceKind>(kind: K): ResourceOf<K>[] {
    return [...this.items.values()].filter((r): r is ResourceOf<K> => r.kind === kind);
  }
  categories(kind: ResourceKind): string[] {
    return [...new Set(this.list(kind).map((r) => r.category))];
  }
  search(query: ResourceQuery): Resource[] {
    const kinds = query.kind === undefined ? null : new Set(Array.isArray(query.kind) ? query.kind : [query.kind]);
    let found = [...this.items.values()].filter((r) =>
      (!kinds || kinds.has(r.kind)) && (!query.category || r.category === query.category) && (!query.where || query.where(r)));
    const terms = normalize(query.text ?? '').split(/[\s,，、]+/).filter(Boolean);
    if (terms.length) {
      found = found.map((r) => ({ r, s: relevance(r, terms) })).filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s).map((x) => x.r);
    }
    return query.limit === undefined ? found : found.slice(0, query.limit);
  }
}
