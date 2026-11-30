import { useEffect, useRef, useState } from 'react'
import { Button } from '../base/Button'
import { Input, type InputProps } from '../base/Input'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import './actions.css'

type RevealInputProps = Omit<InputProps, 'type' | 'ref'> & {
  allowPaste?: boolean
  revealed: boolean
  onRevealChange: (revealed: boolean) => void
  revealLabel?: string
}

export function RevealInput({ allowPaste = false, revealed, onRevealChange, revealLabel = 'API Key', className, disabled, id, ...props }: RevealInputProps) {
  const callback = useRef(onRevealChange)
  callback.current = onRevealChange
  const [pasted, setPasted] = useState(false)
  const canPaste = Boolean(
    allowPaste &&
    !disabled &&
    !props.value &&
    typeof props.onValueChange === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.readText === 'function'
  )

  useEffect(() => {
    if (!pasted) return
    const timer = window.setTimeout(() => setPasted(false), 1400)
    return () => window.clearTimeout(timer)
  }, [pasted])
  useEffect(() => {
    const hide = () => callback.current(false)
    const onVisibilityChange = () => { if (document.hidden) hide() }
    window.addEventListener('blur', hide)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('blur', hide)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      hide()
    }
  }, [])

  const handlePasteClick = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim()
      if (!text) return
      (props.onValueChange as ((value: string, details?: unknown) => void) | undefined)?.(text)
      setPasted(true)
    } catch {
      // Clipboard permission denied or unavailable; leave input unchanged.
    }
  }

  return (
    <span
      className="curator-reveal-input"
      data-has-paste={canPaste ? 'true' : undefined}
      onBlur={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          if (revealed) onRevealChange(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && revealed) {
          event.preventDefault()
          event.stopPropagation()
          onRevealChange(false)
        }
      }}
    >
      <Input {...props} id={id} className={cx(className, 'curator-reveal-input-field')} disabled={disabled} type={revealed ? 'text' : 'password'} />
      {canPaste ? (
        <Button
          id={id ? `${id}-paste` : undefined}
          className="curator-reveal-input-paste"
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={disabled}
          aria-label={`从剪贴板粘贴 ${revealLabel}`}
          title={`粘贴 ${revealLabel}`}
          onClick={() => void handlePasteClick()}
        >
          <span className="t-icon-swap" data-state={pasted ? 'b' : 'a'} aria-hidden="true">
            <span className="t-icon" data-icon="a"><Icon name="ClipboardPaste" size={15} /></span>
            <span className="t-icon" data-icon="b"><Icon name="Check" size={15} /></span>
          </span>
        </Button>
      ) : null}
      <Button
        id={id ? `${id}-reveal` : undefined}
        className="curator-reveal-input-toggle"
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={disabled}
        aria-label={`显示 ${revealLabel}`}
        aria-pressed={revealed}
        aria-controls={id}
        title={`${revealed ? '隐藏' : '显示'} ${revealLabel}`}
        onClick={() => onRevealChange(!revealed)}
      >
        <span className="t-icon-swap" data-state={revealed ? 'b' : 'a'} aria-hidden="true">
          <span className="t-icon" data-icon="a"><Icon name="Eye" size={16} /></span>
          <span className="t-icon" data-icon="b"><Icon name="EyeOff" size={16} /></span>
        </span>
      </Button>
    </span>
  )
}
