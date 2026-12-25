type Schema = Record<string, unknown> & { type?: string | string[]; properties?: Record<string, Schema>; items?: Schema; enum?: unknown[]; anyOf?: Schema[]; oneOf?: Schema[]; required?: string[]; const?: unknown; description?: string; default?: unknown; additionalProperties?: Schema | boolean; minimum?: number; maximum?: number; prefixItems?: Schema[] };

const literal = (v: unknown) => (typeof v === 'string' ? `"${v}"` : JSON.stringify(v));
/** JSON Schema → 类 TypeScript 的紧凑写法。全部命令的完整 schema 有两万多词元，这样写只需几千，且模型同样看得懂 */
export function typeText(s: Schema, depth = 0): string {
  if (s.const !== undefined) return literal(s.const);
  if (s.enum) return s.enum.map(literal).join('|');
  const union = s.anyOf ?? s.oneOf;
  if (union) return [...new Set(union.map((x) => typeText(x, depth)))].join(' | ');
  if (s.prefixItems) return `[${s.prefixItems.map((x) => typeText(x, depth + 1)).join(', ')}]`;
  switch (s.type) {
    case 'array': { const inner = s.items ? typeText(s.items, depth + 1) : 'any'; return inner.includes('|') ? `(${inner})[]` : `${inner}[]`; }
    case 'object': return s.properties && Object.keys(s.properties).length ? `{${fields(s, depth + 1)}}` : `{[key]: ${typeof s.additionalProperties === 'object' ? typeText(s.additionalProperties, depth + 1) : 'any'}}`;
    case 'integer': case 'number': return range(s);
    case 'null': case 'string': case 'boolean': return s.type;
    default: return 'any';
  }
}
function range(s: Schema): string {
  const ok = (v: number | undefined): v is number => v !== undefined && Math.abs(v) < 1e6;
  const base = s.type === 'integer' ? 'int' : 'number', { minimum: a, maximum: b } = s;
  return ok(a) && ok(b) ? `${base}(${a}..${b})` : base;
}
/** 嵌套过深的部分只写「…」，需要时由 describe_commands 查看完整 schema */
function fields(s: Schema, depth: number): string {
  if (depth > 4) return '…';
  const required = new Set(s.required ?? []);
  return Object.entries(s.properties ?? {}).map(([k, v]) => {
    const value = v.default !== undefined && v.default !== null && typeof v.default !== 'object' ? `=${literal(v.default)}` : '', note = v.description && depth <= 2 ? ` /*${v.description}*/` : '';
    return `${k}${required.has(k) && v.default === undefined ? '' : '?'}: ${typeText(v, depth)}${value}${note}`;
  }).join(', ');
}
export const signature = (tool: { name: string; description: string; inputSchema: Record<string, unknown> }): string => `${tool.name}(${fields(tool.inputSchema as Schema, 1)}) — ${tool.description}`;
