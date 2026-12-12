import { Circle, Palette } from 'lucide-react'
import type { GraphStyle } from '@shared/types/memory'
import { useT } from '@/lib/i18n'
import { Segmented } from './parts'

/**
 * Colorful (one hue per folder) or single — single is the accent chosen under
 * Settings → Appearance, so the graph matches the rest of the app.
 */
export function GraphStyleControl({
  style,
  onChange,
  labelClassName
}: {
  style: GraphStyle
  onChange: (s: GraphStyle) => void
  labelClassName?: string
}) {
  const t = useT()
  return (
    <Segmented
      label={t.memory.graphStyle}
      value={style.mode}
      labelClassName={labelClassName}
      options={[
        { id: 'colorful', label: t.memory.colorful, title: t.memory.colorfulTitle, icon: Palette },
        { id: 'single', label: t.memory.single, title: t.memory.singleTitle, icon: Circle }
      ]}
      // The phone app's own single color rides along untouched.
      onChange={(mode) => mode !== style.mode && onChange({ ...style, mode })}
    />
  )
}
