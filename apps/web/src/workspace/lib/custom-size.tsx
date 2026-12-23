import type { Size } from '@opencut/core';
import { Link2, Unlink2 } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, Field, IconButton, NumberField, openDialog } from '@/ui';

const even = (n: number) => Math.min(8192, Math.max(16, Math.round(n / 2) * 2));
function CustomSize({ initial, done }: { initial: Size; done(v: Size | null): void }) {
  const [size, setSize] = useState(initial), [locked, setLocked] = useState(false);
  const aspect = initial.width / initial.height;
  return (
    <Dialog title="自定义画布尺寸" width={360} onClose={() => done(null)} footer={<><Button onClick={() => done(null)}>取消</Button><Button variant="primary" onClick={() => done(size)}>确定</Button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <Field label="宽 × 高">
          <NumberField label="画布宽" value={size.width} min={16} max={8192} step={2} width={88} onCommit={(v) => setSize({ width: even(v), height: locked ? even(v / aspect) : size.height })} />
          <IconButton icon={locked ? Link2 : Unlink2} active={locked} size="s" label={locked ? '取消锁定比例' : '锁定比例'} onClick={() => setLocked(!locked)} />
          <NumberField label="画布高" value={size.height} min={16} max={8192} step={2} width={88} onCommit={(v) => setSize({ height: even(v), width: locked ? even(v * aspect) : size.width })} />
        </Field>
        <div style={{ color: 'var(--text-3)' }}>元素位置按比例保存，改尺寸不会打乱布局。</div>
      </div>
    </Dialog>
  );
}
export const openCustomSize = (initial: Size): Promise<Size | null> => new Promise((resolve) => { openDialog((close) => <CustomSize initial={initial} done={(v) => { close(); resolve(v); }} />); });
