import type { ComponentPropsWithRef, ReactNode } from 'react'
import { SurfaceMaterialProvider } from '../../ui/base/SurfaceMaterial'
import { cx } from '../../ui/base/utils'
import { NewtabGlassSurface } from './NewtabGlassSurface'

export function NewtabDialogGlassPanel({
  className,
  ...props
}: ComponentPropsWithRef<'div'>) {
  return (
    <NewtabGlassSurface
      {...props}
      tone="panel"
      className={cx('newtab-glass-dialog', className)}
    />
  )
}

export function NewtabDialogGlassSurface({ children }: { children: ReactNode }) {
  return (
    <SurfaceMaterialProvider component={NewtabDialogGlassPanel}>
      {children}
    </SurfaceMaterialProvider>
  )
}
