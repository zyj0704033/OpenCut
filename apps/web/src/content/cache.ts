/** 按最近使用淘汰的小缓存；weight 为每项占用，缺省按个数计 */
export class Lru<T> {
  private readonly map = new Map<string, { value: T; weight: number }>();
  private total = 0;
  private readonly limit: number;
  constructor(limit: number) { this.limit = limit; }
  get(key: string): T | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    this.map.delete(key); this.map.set(key, hit);
    return hit.value;
  }
  set(key: string, value: T, weight = 1): void {
    this.delete(key);
    this.map.set(key, { value, weight }); this.total += weight;
    for (const [k, v] of this.map) { if (this.total <= this.limit || k === key) break; this.map.delete(k); this.total -= v.weight; }
  }
  delete(key: string): void { const old = this.map.get(key); if (old) { this.total -= old.weight; this.map.delete(key); } }
}
