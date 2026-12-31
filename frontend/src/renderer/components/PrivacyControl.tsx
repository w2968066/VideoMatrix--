import type { InputHTMLAttributes } from 'react'
import { HIDDEN_PATH, usePrivacy } from '../privacy'

export function PrivatePathInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const enabled = usePrivacy(state => state.enabled)
  const filled = props.value !== undefined && String(props.value).length > 0
  return <input {...props} {...(enabled ? {
    value: filled ? HIDDEN_PATH : '', defaultValue: undefined, readOnly: true, onChange: undefined,
    title: '隐私模式已开启，关闭后可编辑路径', placeholder: filled ? undefined : '未设置', autoComplete: 'off',
  } : {})} />
}

export function PrivacyControl() {
  const { enabled, setEnabled } = usePrivacy()
  return <button type="button" aria-label="隐私模式" aria-pressed={enabled}
    title={enabled ? '已隐藏路径、文件名和详细日志；点击恢复显示' : '隐藏路径、文件名和详细日志，便于截图；不修改素材或任务'}
    onClick={() => setEnabled(!enabled)}
    className={`h-7 inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[4px] border px-2.5 text-[11px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${enabled ? 'border-accent/60 bg-accent/10 text-accent' : 'border-border/[0.10] text-foreground/85 hover:border-accent/60 hover:text-accent'}`}>
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-3.5 w-3.5">
      <path d="M12 3 4.5 6v5c0 4.5 3 7.8 7.5 10 4.5-2.2 7.5-5.5 7.5-10V6L12 3Z" />
      {enabled ? <path d="m8.5 12 2.3 2.3 4.7-4.7" /> : <path d="M12 8v5m0 3v.1" />}
    </svg>
    {enabled ? '隐私已开启' : '隐私保护'}
  </button>
}
